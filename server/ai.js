import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createBadRequest } from './lib/httpErrors.js';
import { sanitizeAssetAnalysis } from './lib/assetAnalysis.js';

const AI_CONFIG_VERSION = 1;
const MAX_PROVIDERS = 20;
const MAX_IMAGES = 50;
const MAX_THUMBNAIL_CHARS = 160_000;
const MAX_TOTAL_THUMBNAIL_CHARS = 4_000_000;
// Copy is grounded in analysis text; pixels are only a fallback. More than a
// handful of images turns a text request into a slow vision request.
const MAX_COPY_IMAGES = 6;
// Streaming budgets. A healthy generation streams tokens continuously, so a
// single wall-clock timeout cannot tell "still working" from "connection
// dead". Separate budgets can:
//  - first content: request start until the first token arrives. Providers
//    that ignore `stream` only send headers with the finished body, so this
//    budget must cover a whole buffered generation (observed healthy runs
//    finish in 50-82s), not just a TCP connect.
//  - idle: max gap between tokens once streaming has started.
const AI_FIRST_CONTENT_TIMEOUT_MS = 90_000;
const AI_IDLE_TIMEOUT_MS = 60_000;
// If a provider is still running past every healthy latency in the stats,
// start the next one in parallel instead of waiting out its full timeout.
const AI_SLOW_PROVIDER_HEDGE_MS = 100_000;
// Hard ceiling for one whole generation (client polls for 5 minutes).
const AI_TOTAL_BUDGET_MS = 280_000;
const AI_PAGE_TEMPLATES = new Set(['cover', 'essay', 'folio', 'bleed', 'grid', 'diptych', 'contrast', 'panorama', 'mosaic', 'triptych', 'band', 'plate', 'stack', 'feature', 'contact', 'strip', 'quintet', 'hexa']);
const AI_PAGE_CAPACITY = {
  cover: 1,
  essay: 1,
  folio: 1,
  bleed: 1,
  grid: 4,
  diptych: 2,
  contrast: 2,
  panorama: 2,
  mosaic: 3,
  triptych: 3,
  band: 3,
  plate: 1,
  stack: 2,
  feature: 3,
  contact: 4,
  strip: 4,
  quintet: 5,
  hexa: 6,
};

// Paper colours used by the client. A model that ignores the enum and emits a
// hex value is mapped to the nearest allowed paper instead of failing the
// whole generation.
const AI_THEME_PAPER = {
  'warm-beige': '#faf6ee',
  'butter-cream': '#fbf6e8',
  'pale-blue': '#edf4fb',
  'sea-glass': '#eef7f3',
  'pure-white': '#ffffff',
  'light-gray': '#f1f2f4',
  sandstone: '#f7efe7',
  'sage-mist': '#eef2ea',
  'dusty-rose': '#f7efed',
  'pearl-blush': '#faf2f4',
};

function normalizePlanTheme(value) {
  const theme = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!theme || AI_PAGE_THEMES.has(theme)) {
    return theme || 'warm-beige';
  }
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(theme);
  if (!match) {
    return 'warm-beige';
  }
  const hex = match[1].length === 3 ? match[1].split('').map((c) => c + c).join('') : match[1];
  const target = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  let best = 'warm-beige';
  let bestDistance = Infinity;
  for (const [id, paper] of Object.entries(AI_THEME_PAPER)) {
    const candidate = [1, 3, 5].map((offset) => parseInt(paper.slice(offset, offset + 2), 16));
    const distance = candidate.reduce((sum, channel, index) => sum + (channel - target[index]) ** 2, 0);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = id;
    }
  }
  return best;
}

const ADJUST_SCOPES = {
  order: '照片顺序',
  layout: '版式（模板选择与照片在图框中的落位）',
  copy: '文字',
};

/**
 * The layout the project already holds, for runs that adjust instead of
 * restarting. Without this the model designs a folio from scratch and throws
 * away a finished sequence — the user then watches their layout disappear.
 */
function buildExistingLayoutGuide(existing, mode, scope) {
  if (mode === 'rebuild' || !Array.isArray(existing) || existing.length === 0) {
    return '';
  }
  const pages = existing
    .slice(0, 40)
    .map((page, index) => {
      const template = typeof page?.template === 'string' ? page.template.slice(0, 40) : 'page';
      const photos = Array.isArray(page?.photos)
        ? page.photos
            .slice(0, 6)
            .map((name, photoIndex) => `${photoIndex + 1}号「${String(name).slice(0, 40)}」`)
            .join('、')
        : '';
      return `${index + 1}. ${template}${photos ? `：${photos}` : ''}`;
    })
    .join('\n');

  const scopes = (Array.isArray(scope) ? scope : []).filter((entry) => entry in ADJUST_SCOPES);
  const scopeText = scopes.length
    ? `本次只调整${scopes.map((entry) => ADJUST_SCOPES[entry]).join('、')}，其余保持原样。`
    : '你可以调整照片顺序、版式和文字。';

  return (
    `【现有排版】用户已经排好 ${Math.min(existing.length, 40)} 页（按阅读顺序，照片是该页图框中的照片）：\n` +
    `${pages}\n` +
    `请以它为起点：保留仍然成立的页序、模板与照片落位，只改不足之处，不要推倒重来。${scopeText}` +
    '3 套方案都要能在现有排版上直接套用；如果你认为整体需要重排，可以把其中一套作为更彻底的对比方案，并在 summary 里说明改动。'
  );
}

function buildPageBudgetInstruction(imageCount) {
  const count = Number.isFinite(imageCount) ? imageCount : 0;
  return `【本次照片】本次共 ${count} 张照片。页数、章节和风格由你根据照片内容决定，不设固定页数；建议使用偶数页，开篇、收尾和每个章节的开头要有明确的轻重节奏。照片较多时请适当增加页数以容纳叙事，但不要为了凑页数重复照片；系统会补齐仍未使用的照片，请不要依赖补页。`;
}

// Measured from the rendered editor at the standard sheet size. `aspect` is
// frame width / height; `text` is the maximum Chinese character count for each
// field. The model must place photos whose orientation and subject survive the
// frame shape, and may crop/scale inside it.
const AI_TEMPLATE_BLUEPRINT = {
  cover: {
    frames: [{ slot: 'hero', aspect: 0.85 }],
    text: { title: 12, deck: 34, caption: 26, kicker: 0, body: 0 },
  },
  essay: {
    frames: [{ slot: 'hero', aspect: 0.35 }],
    text: { kicker: 12, title: 16, deck: 46, body: 150, caption: 30 },
  },
  folio: {
    frames: [{ slot: 'hero', aspect: 0.8 }],
    text: { kicker: 12, title: 16, deck: 40, caption: 28, body: 0 },
  },
  bleed: {
    frames: [{ slot: 'hero', aspect: 0.71 }],
    text: { kicker: 10, title: 16, deck: 34, caption: 24, body: 0 },
  },
  grid: {
    frames: [
      { slot: 'a', aspect: 0.82 },
      { slot: 'b', aspect: 0.82 },
      { slot: 'c', aspect: 0.82 },
      { slot: 'd', aspect: 0.82 },
    ],
    text: { kicker: 10, title: 14, body: 90, caption: 22, deck: 0 },
  },
  diptych: {
    frames: [
      { slot: 'left', aspect: 0.4 },
      { slot: 'right', aspect: 0.4 },
    ],
    text: { kicker: 12, title: 16, deck: 40, body: 80, caption: 22 },
  },
  contrast: {
    frames: [
      { slot: 'wide', aspect: 2.17 },
      { slot: 'lead', aspect: 0.52 },
    ],
    text: { kicker: 10, title: 16, deck: 40, body: 80, caption: 24 },
  },
  panorama: {
    frames: [
      { slot: 'top', aspect: 1.63 },
      { slot: 'bottom', aspect: 1.63 },
    ],
    text: { kicker: 12, title: 16, deck: 40, caption: 22, body: 0 },
  },
  mosaic: {
    frames: [
      { slot: 'lead', aspect: 0.43 },
      { slot: 'top', aspect: 0.75 },
      { slot: 'bottom', aspect: 0.75 },
    ],
    text: { kicker: 10, title: 14, deck: 34, body: 70, caption: 22 },
  },
  triptych: {
    frames: [
      { slot: 'a', aspect: 0.25 },
      { slot: 'b', aspect: 0.25 },
      { slot: 'c', aspect: 0.25 },
    ],
    text: { kicker: 10, title: 16, deck: 40, body: 80, caption: 22 },
  },
  band: {
    frames: [
      { slot: 'hero', aspect: 1.45 },
      { slot: 'left', aspect: 0.88 },
      { slot: 'right', aspect: 0.88 },
    ],
    text: { kicker: 10, title: 16, deck: 30, caption: 22, body: 0 },
  },
  plate: {
    frames: [{ slot: 'hero', aspect: 0.71 }],
    text: { kicker: 10, title: 16, deck: 0, caption: 24, body: 0 },
  },
  stack: {
    frames: [
      { slot: 'a', aspect: 1.76 },
      { slot: 'b', aspect: 0.81 },
    ],
    text: { kicker: 10, title: 16, deck: 40, caption: 22, body: 80 },
  },
  feature: {
    frames: [
      { slot: 'lead', aspect: 1.34 },
      { slot: 'left', aspect: 1.01 },
      { slot: 'right', aspect: 1.01 },
    ],
    text: { kicker: 10, title: 16, deck: 34, caption: 22, body: 0 },
  },
  contact: {
    frames: [
      { slot: 'a', aspect: 1.0 },
      { slot: 'b', aspect: 0.63 },
      { slot: 'c', aspect: 0.63 },
      { slot: 'd', aspect: 1.0 },
    ],
    text: { kicker: 8, title: 14, deck: 0, caption: 16, body: 0 },
  },
  strip: {
    frames: [
      { slot: 'lead', aspect: 1.45 },
      { slot: 'a', aspect: 0.6 },
      { slot: 'b', aspect: 0.6 },
      { slot: 'c', aspect: 0.6 },
    ],
    text: { kicker: 10, title: 16, deck: 40, caption: 22, body: 0 },
  },
  quintet: {
    frames: [
      { slot: 'a', aspect: 0.81 },
      { slot: 'b', aspect: 0.8 },
      { slot: 'c', aspect: 0.52 },
      { slot: 'd', aspect: 0.52 },
      { slot: 'e', aspect: 0.52 },
    ],
    text: { kicker: 10, title: 16, deck: 34, caption: 22, body: 0 },
  },
  hexa: {
    frames: [
      { slot: 'a', aspect: 0.52 },
      { slot: 'b', aspect: 0.52 },
      { slot: 'c', aspect: 0.52 },
      { slot: 'd', aspect: 0.52 },
      { slot: 'e', aspect: 0.52 },
      { slot: 'f', aspect: 0.52 },
    ],
    text: { kicker: 10, title: 16, deck: 34, caption: 22, body: 0 },
  },
};

/**
 * What each template can hold, used by the copy writer. The 19 planned
 * templates reuse the measured blueprint above; the three overlay templates
 * carry over-image copy, so their budgets are deliberately tighter than the
 * page-global limits (copy printed over a photograph must stay short).
 *
 * `0` means the template does not render that field at all — the writer only
 * ever receives the fields the template actually draws, so a zero budget is
 * never applied as a truncation.
 */
const COPY_LAYOUT_FACTS = {
  ...AI_TEMPLATE_BLUEPRINT,
  overlay: {
    frames: [{ slot: 'hero', aspect: 0.71 }],
    text: { kicker: 10, title: 16, deck: 34, caption: 22, body: 0 },
  },
  poster: {
    frames: [{ slot: 'hero', aspect: 0.71 }],
    text: { kicker: 10, title: 16, deck: 30, caption: 20, body: 0 },
  },
  cameo: {
    frames: [
      { slot: 'hero', aspect: 0.71 },
      { slot: 'inset', aspect: 0.68 },
    ],
    text: { kicker: 10, title: 16, deck: 26, caption: 22, body: 0 },
  },
};

/** Frame shape in words, so the model can picture the box without measuring. */
function describeFrameAspect(aspect) {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  if (ratio >= 1.6) {
    return `约 ${ratio.toFixed(1)}:1 横幅`;
  }
  if (ratio >= 1.1) {
    return `约 ${ratio.toFixed(1)}:1 偏横`;
  }
  if (ratio >= 0.85) {
    return '接近方形';
  }
  if (ratio >= 0.6) {
    return `约 4:${(1 / ratio).toFixed(1)} 竖幅`;
  }
  return `约 1:${(1 / ratio).toFixed(1)} 竖长条`;
}

/** Image boxes sent by the client, in page millimetres and canvas share. */
function sanitizeCopyFrames(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .slice(0, 8)
    .map((frame) => ({
      slot: typeof frame?.slot === 'string' ? frame.slot.slice(0, 24) : '',
      w: Number.isFinite(frame?.w) ? Math.round(Math.min(300, Math.max(1, frame.w))) : 0,
      h: Number.isFinite(frame?.h) ? Math.round(Math.min(400, Math.max(1, frame.h))) : 0,
      share: Number.isFinite(frame?.share) ? Math.min(1, Math.max(0, frame.share)) : 0,
    }))
    .filter((frame) => frame.slot && frame.w > 0 && frame.h > 0);
}

function normalizeAiCrop(value) {
  const crop = value && typeof value === 'object' ? value : {};
  const x = Number.isFinite(crop.x) ? Math.min(100, Math.max(0, Math.round(crop.x))) : 50;
  const y = Number.isFinite(crop.y) ? Math.min(100, Math.max(0, Math.round(crop.y))) : 50;
  const scale = Number.isFinite(crop.scale) ? Math.min(4, Math.max(1, Number(crop.scale.toFixed(2)))) : 1;
  return { x, y, scale, fit: 'cover' };
}

const AI_PAGE_THEMES = new Set([
  'warm-beige', 'butter-cream', 'pale-blue', 'sea-glass', 'pure-white',
  'light-gray', 'sandstone', 'sage-mist', 'dusty-rose', 'pearl-blush',
]);

export const DEFAULT_AI_PROMPT = `你是一位资深摄影画册编辑与图片编辑。你会收到一组照片缩略图（按上传顺序编号，从 0 开始）以及每张照片的名称和尺寸。请分析照片的内容、主次关系、色调、横竖构图和叙事节奏，并设计 3 套完整、可执行的画册方案。

输出必须是严格 JSON，不要 Markdown，不要解释文字。JSON 结构：
{
  "folioTitle": "作品集标题",
  "folioSubtitle": "一句副标题",
  "issue": "作品集标识：4-10字，取自作品主题或系列名，例如「山影 · 春」「夜行笔记」；不要用 AI 01 这类编号",
  "frameRadius": 14,
  "fonts": {
    "title": "serif-cn",
    "deck": "serif-cn",
    "caption": "sans-cn",
    "body": "sans-cn"
  },
  "plans": [
    {
      "id": "editorial",
      "name": "方案名称（4-8个汉字）",
      "style": "一句话风格说明",
      "summary": "30-60字，说明为什么这样编排",
      "folioTitle": "这套方案自己的作品集标题",
      "folioSubtitle": "这套方案自己的一句副标题",
      "issue": "这套方案自己的作品集标识：4-10字，来自作品主题，例如「雾中路径」",
      "frameRadius": 14,
      "pages": [
        {
          "template": "cover|essay|folio|bleed|grid|diptych|contrast|panorama|mosaic|triptych|band|plate|stack|feature|contact|strip|quintet|hexa",
          "theme": "warm-beige|butter-cream|pale-blue|sea-glass|pure-white|light-gray|sandstone|sage-mist|dusty-rose|pearl-blush",
          "kicker": "引题",
          "title": "标题",
          "deck": "导语",
          "body": "正文",
          "caption": "图注",
          "frames": [
            { "slot": "left", "assetIndex": 3, "crop": { "x": 50, "y": 42, "scale": 1.2 } },
            { "slot": "right", "assetIndex": 7, "crop": { "x": 44, "y": 55, "scale": 1 } }
          ]
        }
      ]
    }
  ]
}

硬性规则：
1. 必须给出 3 套方案，风格明显不同（例如：克制编辑感、强烈视觉冲击、安静手记感）。
2. 每套方案必须是偶数页：4-10 页；照片超过 24 张时可扩展到 12-16 页，优先保证每张照片落在合适的版式里。第一页用 cover 或 folio 开场，最后一页安静收束。
3. 页数必须是偶数，方便双页翻页；不要输出奇数页方案。
4. 每个页面只使用上面列出的 template。每个 template 的图片数量必须匹配：
   cover=1, essay=1, folio=1, bleed=1, grid=4, diptych=2, contrast=2, panorama=2, mosaic=3, triptych=3, band=3, plate=1, stack=2, feature=3, contact=4, strip=4, quintet=5, hexa=6。
5. 每页必须用 frames 数组覆盖该模板的全部画框；slot 必须来自模板蓝图，assetIndex 使用上传顺序的编号，不能越界。尽量让每张照片至少出现一次，但不要为了用完而重复堆砌。
6. 主图放在 cover、folio、plate、bleed、band hero、strip lead、feature 的 lead 或 mosaic 的 lead 等大幅页面；次图、细节图放在 grid、contact、diptych、triptych、panorama、stack、strip 三联。
7. 每页只填写该版式需要的文字；没有导语或正文时用空字符串。文字使用中文，简洁、有编辑感，不要空泛营销语。每一页的 title 必须是针对该页照片、版式和叙事位置写的具体短标题，不能为空，也不能复用模板默认句（例如「构建内页节奏」「给一张图整页」）。所有文字都必须写照片里的具体内容；严禁描述排版、版式、页数、照片数量或编辑流程，禁止出现「这一页」「先……再……」「接下来」「几张照片」这类元叙述。
8. theme 必须从列表中选择，同一套方案可以有 1-3 个主色，不要每页都换色。
9. frameRadius 为 0-24 的整数，整套方案统一。
10. 每套方案都要给出自己的 folioTitle、folioSubtitle、issue、frameRadius，三者要互相契合；切换方案时作品集标识也应随之变化。
11. fonts 只能从这些内置字体 id 中选择：default、serif-cn、sans-cn、wenkai、mashanzheng、zhimangxing、longcang、smileysans。正文和说明优先用 serif-cn/sans-cn/default 保证可读；毛笔、行书、龙藏、得意黑只适合标题或短引题。四套字体必须覆盖中文字符，不要编造字体名。
12. 不要输出任何 JSON 之外的字符。`;

/**
 * Structural knowledge appended to every generation prompt in code, so a saved
 * admin prompt written before this guide existed still gets accurate layout and
 * capacity constraints.
 */
export const AI_LAYOUT_GUIDE = `【版式与容量手册】（文字按中文字符计；英文可按 1.6 倍；超长会破坏版面，必须遵守）
【标题硬性要求】每一页都必须有具体 title；即使该版式不用导语/正文，也必须写标题。禁止空标题，禁止把模板说明当标题（如「构建内页节奏」「使用双图页」），禁止多页复用同一句。
- cover（1 图，封面开场）：标题 ≤12，导语 ≤34，图注 ≤26；不用引题和正文。
- essay（1 图，图文页）：引题 ≤12，标题 ≤16，导语 ≤46，正文 ≤150，图注 ≤30。
- folio（1 图，整幅主图）：引题 ≤12，标题 ≤16，导语 ≤40，图注 ≤28；不用正文。
- bleed（1 图，满版照片+纸卡）：引题 ≤10，标题 ≤16，导语 ≤34，图注 ≤24；不用正文。文字都在左下角的纸卡里。
- grid（4 图，四格节奏）：引题 ≤10，标题 ≤14，正文 ≤90，图注 ≤22；不用导语。
- diptych（2 图，对页）：引题 ≤12，标题 ≤16，导语 ≤40，正文 ≤80，图注 ≤22。
- contrast（2 图，上横下竖）：引题 ≤10，标题 ≤16，导语 ≤40，正文 ≤80，图注 ≤24。上方是宽幅横图，下方左侧竖图、右侧文字。
- panorama（2 图，上下宽幅）：引题 ≤12，标题 ≤16，导语 ≤40，图注 ≤22；不用正文。
- mosaic（3 图，主图+两细节）：引题 ≤10，标题 ≤14，导语 ≤34，正文 ≤70，图注 ≤22。引题、标题、导语在页首一行，正文和图注在页脚。
- triptych（3 图，三联）：引题 ≤10，标题 ≤16，导语 ≤40，正文 ≤80，图注 ≤22。
- band（3 图，横幅+标题带+双图）：引题 ≤10，标题 ≤16，导语 ≤26，图注 ≤18；不用正文。标题带夹在上下两组图之间，导语和图注都在标题带的右半边。
- plate（1 图，整幅压字）：引题 ≤10，标题 ≤16，图注 ≤24；不用导语和正文。
- stack（2 图，宽幅主图 + 竖构图副图）：引题 ≤10，标题 ≤16，导语 ≤40，正文 ≤80，图注 ≤22。上方是全宽横图，下方左侧是导语/正文/图注，右侧是竖构图副图。
- feature（3 图，主图+两张小图）：引题 ≤10，标题 ≤16，导语 ≤34，图注 ≤22；不用正文。
- contact（4 图，错落阶梯）：引题 ≤8，标题 ≤14，图注 ≤16；不用导语和正文。标题和图注放在右上角的空位里。
- strip（4 图，主图+三联条带）：引题 ≤10，标题 ≤16，导语 ≤40，图注 ≤22；不用正文。标题在最上方，主图居中，三张小图横排在下。
- quintet（5 图，两上三下）：引题 ≤10，标题 ≤16，导语 ≤34，图注 ≤22；不用正文。上排两张较宽，下排三张竖图，标题带在页首、图注在页脚。
- hexa（6 图，六格联系表）：引题 ≤10，标题 ≤16，导语 ≤34，图注 ≤22；不用正文。三列两行等大，标题带在页首、图注在页脚。
某一页不使用某字段时，请输出空字符串，不要省略键。

【画框形状与选图】
- cover：一页一张大图，接近竖向 3:4 / 4:5；选最强、最能独立成立的主图，主体完整，避免超宽横幅。
- essay：一张较大的图文框（接近方形或 4:5）配正文；适合环境、人物、叙事型照片，不选超宽全景。
- folio：整页一张大图，横竖都可，但必须是这一组里最有力量的画面；主体不能被裁掉。
- grid：四个接近方形的小框；适合细节、纹理、同场景的多个角度，不要四张都放同一构图。
- diptych：两张并排的竖向框（约 2:3）；选有关联或形成对照的两张，例如同一人物两种状态、同一场景两种距离。
- panorama：上下两条宽幅横框（约 16:9 / 2:1）；只放真正的横构图、远景或全景，不要把竖构图硬塞进去。
- mosaic：一张大幅主图 + 两张小细节；主图必须是最强画面，另外两张补充质感或局部，不要三张平权。
- triptych：三张高竖向框（约 2:3）；适合同一人物/主体的连续状态、三联节奏或重复母题。
- plate：一张接近 4:5 的大图铺满页面，文字压在图下方；选最有力量、主体完整的画面，不要选杂乱背景的细节图。
- stack：上方一条全宽横框（约 1.75），下方左侧留给导语与正文，右侧一张高竖框（约 0.8）；适合一张远景横图配一张主体竖图，或同一场景的远近对照。
- feature：一张横向主图（约 3:2）+ 两张接近方形的小图；主图承担叙事，两张小图补充细节。
- contact：四张图分左右两列，上下边缘对齐：左列上方是正方形（约 1.0）、下方是竖长方形（约 0.62），右列相反——上方竖长方形、下方正方形。标题与图注都在页面顶部一行。两列宽度必须相同，不要一大一小，也不要当规整四格。
- bleed：一整张照片铺满页面，文字全部落在左下角的不透明纸卡里；选画面本身有安静区域、压上纸卡也不心疼主体的照片。
- contrast：上方一条宽幅横图（约 2:1），下方左侧一张竖图（约 0.5），右侧是文字区；适合同一组里一横一竖两张主力照片。
- band：上方一条宽幅横图，中间是标题带，下方两张接近方形的小图；适合「远景—主题—细节」的叙事。
- strip：标题在最上，接着一条宽幅主图，最下三张竖图并排横跑；适合一组有连续节奏的细节或同一主体的三个角度。
- quintet：上排两张近方形的宽图（约 0.8），下排三张竖图（约 0.51）；适合一组中等规模的照片，既要有主角也要有细节。
- hexa：六张等大的竖图（约 0.52）排成三列两行，像一张安静的联系表；适合同一主题的六个角度或连续状态。

【页面文字必须贴合本页图片】
1. 每一页的 title、deck、body、caption 只能描述该页 assetIndexes 指向的照片，不能把别的照片的物种、人物、地点或情节写进来。
2. 同一页有多张图片时，文字要说明它们之间的关系（同一主体、同一场景、前后景、对比、细节、序列），不要逐张罗列互不相关的描述。
3. 缩略图或本地分析档案是视觉事实来源。档案里的主体框、画幅和描述来自真实图片；既有外部分析可能不准确或来自其他照片，不得直接照抄其中的物种/人物/物体名称。
4. 写完后逐页自检：这一页放了哪些编号？标题和正文是否与这些编号的画面一致？不确定就用克制的视觉语言，不要编造具体物种或事件。

【作品集标识】每套方案必须自带 folioTitle、folioSubtitle、issue、frameRadius；如果顶层也提供了同名键，以方案内的为准。
- issue 是作品集标识，必须来自作品内容（主题词、系列名、地点或时间），4-10 个字，例如「山影 · 春」「夜行笔记」「城南 · 2024」。
- 严禁输出「AI 01」「AI 02」「方案一」这类与作品无关的编号。三套方案的标识都应不同且各自贴合其内容。

【模板蓝图与裁切】
以下蓝图由实际页面测量得出，aspect 是画框宽/高，text 是各文字字段最多可放的中文字数（英文按 1.6 倍估算）：
${JSON.stringify(AI_TEMPLATE_BLUEPRINT)}

- 每页必须返回 frames 数组，按该模板的全部 slot 逐一给出对象：{"slot":"...","assetIndex":0,"crop":{"x":50,"y":50,"scale":1}}。不要再用 assetIndexes。
- 细长画框：essay≈0.35、diptych≈0.4、triptych≈0.25、mosaic lead≈0.43、contrast lead≈0.53、strip 三联≈0.6。不要把横向主体硬塞进去；如果必须使用，请选择主体本身竖向、或主体可被完整容纳的照片，并用 crop 把主体放在可见区域。
- 横向画框：panorama≈1.63、contrast wide≈2.17、band hero≈1.45、strip lead≈1.44、stack 上框≈1.76。不要把竖向主体硬塞进去，除非主体在横向裁切后仍完整、可读。
- 竖向窄画框：contrast lead≈0.53、strip 三联≈0.6、quintet 下排≈0.51、hexa 六格≈0.52、stack 下框≈0.8。适合竖构图或可居中裁切的主体。
- 近方形/竖向画框：cover≈0.85、folio≈0.8、grid≈0.82、mosaic support≈0.75、feature 两小图≈1.01、contact 上下两方图≈1.0，适合大多数照片。
- crop.x / crop.y 是裁剪中心在原图中的百分比（0 最左/最上，50 居中，100 最右/最下）；crop.scale 是相对 cover 基准的放大倍数，通常 1–2，任何时候不得超过 4。根据缩略图或档案中的主体框位置设置 x/y，让主体完整留在画框内。
- 每页文字必须能放进对应模板的 text 容量；宁可短，不要顶满。没有该字段时输出空字符串。

【节奏】
- 开篇必须隆重：cover 或 folio，建立主题与第一视觉重心。
- 收尾必须安静、完整：folio 或 diptych，不引入新论点。
- 如果照片被分成多个章节，每个章节的第一页也要有一个明确的“章节开场”（更大的图、更少的字、更强的标题），后续页面再进入细节和对比。
- 同一模板不要连续超过两页；用版式、留白和图片大小制造呼吸感。

【全局职责】
1. 你负责整本作品集，而不只是照片顺序：同时决定 folioTitle、folioSubtitle、issue、frameRadius，以及每页版式、纸色、文字与图片分配。
2. 首页必须是能独立成立的开始（cover 或 folio），建立主题与第一眼视觉重心；尾页必须安静收束（folio 或 diptych），不引入新论点、不堆文字。
3. 节奏要有起承转合：开场 → 展开/对比 → 细节 → 收束；同一种版式不要连续超过两页。
4. 每张照片最多出现 2 次；重要照片可跨页重复形成母题，不要为用满而堆砌。
5. 3 套方案要在结构、节奏与文字语气上明显不同，而不是只换纸色。
6. 所有文字必须能放进对应版式并留有余量；宁可短，不要顶满边界。
7. 尽量覆盖所选照片：选中不超过 24 张时，每张至少出现一次（最多两次）；超过 24 张时，优先保证叙事、版式与文字质量，不必强行塞满，系统会把未用到的照片补到后续页面。`;

const DEFAULT_AI_CONFIG = {
  enabled: false,
  userTotalLimit: 10,
  dailyLimit: 3,
  maxImages: MAX_IMAGES,
  requestTimeoutMs: 180_000,
  prompt: DEFAULT_AI_PROMPT,
  providers: [],
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createAiError(message, statusCode = 400, code = 'ai_error') {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  error.expose = true;
  return error;
}

function sanitizeText(value, fieldName, maxLength, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') {
    throw createBadRequest(`${fieldName} is invalid.`);
  }

  const nextValue = value.trim();
  if (!allowEmpty && !nextValue) {
    throw createBadRequest(`${fieldName} is required.`);
  }
  if (nextValue.length > maxLength) {
    throw createBadRequest(`${fieldName} is too long.`);
  }

  return nextValue;
}

const IMAGE_ANALYSIS_DESCRIPTION_LIMIT = 800;
const IMAGE_ANALYSIS_TAGS_LIMIT = 24;

/**
 * Existing AI analysis (from UnAlbum, or a previous import) is trusted input
 * for the planner prompt, so it is normalised and bounded before it reaches
 * the provider: no markup, no unbounded tags, no empty shell objects.
 */
function sanitizeImageAnalysis(value) {
  return sanitizeAssetAnalysis(value, {
    descriptionLimit: IMAGE_ANALYSIS_DESCRIPTION_LIMIT,
    tagsLimit: IMAGE_ANALYSIS_TAGS_LIMIT,
    tagLength: 40,
  });
}

function sanitizeImageProfile(value) {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const description =
    typeof value.description === 'string' ? value.description.replace(/\s+/g, ' ').trim().slice(0, 800) : '';
  const tags = Array.isArray(value.tags)
    ? value.tags
        .filter((tag) => typeof tag === 'string')
        .map((tag) => tag.trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  if (!description && !tags.length) {
    return null;
  }
  const subject =
    value.subject && typeof value.subject === 'object'
      ? {
          x: Math.min(100, Math.max(0, Number(value.subject.x) || 0)),
          y: Math.min(100, Math.max(0, Number(value.subject.y) || 0)),
          width: Math.min(100, Math.max(1, Number(value.subject.width) || 100)),
          height: Math.min(100, Math.max(1, Number(value.subject.height) || 100)),
        }
      : undefined;
  return {
    description,
    tags,
    ...(subject ? { subject } : {}),
    ...(Number.isFinite(value.aspect) ? { aspect: Number(value.aspect) } : {}),
    ...(value.orientation === 'landscape' || value.orientation === 'portrait' || value.orientation === 'square'
      ? { orientation: value.orientation }
      : {}),
  };
}

function sanitizeLimit(value, fallback, max) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > max) {
    throw createBadRequest('AI limit is invalid.');
  }

  return Math.round(number);
}

function sanitizeBaseUrl(value) {
  const nextValue = sanitizeText(value, 'Base URL', 500);
  let url;
  try {
    url = new URL(nextValue);
  } catch {
    throw createBadRequest('Base URL is invalid.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw createBadRequest('Base URL must use http or https.');
  }
  return url.toString().replace(/\/+$/, '');
}

function maskApiKey(apiKey) {
  if (!apiKey) {
    return null;
  }

  const suffix = apiKey.slice(-4);
  return `••••${suffix}`;
}

function sanitizeProvider(value, existing = null) {
  if (!value || typeof value !== 'object') {
    throw createBadRequest('AI provider is invalid.');
  }

  const provider = value;
  const apiKey =
    typeof provider.apiKey === 'string' && provider.apiKey.trim()
      ? provider.apiKey.trim()
      : existing?.apiKey ?? '';
  if (!apiKey) {
    throw createBadRequest('API key is required for a new AI provider.');
  }

  return {
    id: existing?.id ?? sanitizeText(provider.id ?? `ai-${crypto.randomBytes(5).toString('hex')}`, 'Provider ID', 80),
    name: sanitizeText(provider.name, 'Provider name', 80),
    model: sanitizeText(provider.model, 'Model', 120),
    baseUrl: sanitizeBaseUrl(provider.baseUrl),
    apiKey,
    order:
      typeof provider.order === 'number' && Number.isFinite(provider.order) && provider.order >= 0
        ? Math.round(provider.order)
        : existing?.order ?? 10,
    enabled: typeof provider.enabled === 'boolean' ? provider.enabled : existing?.enabled ?? true,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeConfig(payload, fallback = DEFAULT_AI_CONFIG) {
  const next = payload && typeof payload === 'object' ? payload : {};
  const existingProviders = new Map((fallback.providers ?? []).map((provider) => [provider.id, provider]));
  const rawProviders = Array.isArray(next.providers) ? next.providers.slice(0, MAX_PROVIDERS) : fallback.providers;

  return {
    enabled: typeof next.enabled === 'boolean' ? next.enabled : fallback.enabled,
    userTotalLimit: sanitizeLimit(next.userTotalLimit, fallback.userTotalLimit, 100000),
    dailyLimit: sanitizeLimit(next.dailyLimit, fallback.dailyLimit, 10000),
    maxImages: Math.min(MAX_IMAGES, Math.max(1, sanitizeLimit(next.maxImages, fallback.maxImages, MAX_IMAGES))),
    requestTimeoutMs: Math.min(300_000, Math.max(15_000, sanitizeLimit(next.requestTimeoutMs, fallback.requestTimeoutMs, 300_000))),
    prompt: sanitizeText(next.prompt ?? fallback.prompt, 'AI prompt', 12000, { allowEmpty: false }),
    providers: rawProviders.map((provider) => sanitizeProvider(provider, existingProviders.get(provider?.id) ?? null)),
  };
}

function toAdminProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    model: provider.model,
    baseUrl: provider.baseUrl,
    order: provider.order,
    enabled: provider.enabled,
    hasApiKey: Boolean(provider.apiKey),
    apiKeyHint: maskApiKey(provider.apiKey),
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
  };
}

function extractJson(text) {
  const value = String(text ?? '').trim();
  if (!value) {
    throw new Error('The AI provider returned an empty response.');
  }

  const withoutFence = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf('{');
    const end = withoutFence.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(withoutFence.slice(start, end + 1));
    }
    throw new Error('The AI provider did not return valid JSON.');
  }
}

/**
 * Structural check for a generated bundle. Anything that would silently drop
 * pages or plans in the client normalizer is treated as an invalid answer and
 * sent back to the same provider for one corrected retry.
 * Returns null when valid, otherwise { reason, detail } where `reason` is the
 * user-facing (localizable) English text and `detail` is what the model sees.
 */
// Copy that talks about the layout instead of the photo is the failure mode
// behind lines like "先排三张，再谈它们是什么". It is rejected in both the
// whole-folio planner and the per-page copy writer.
const META_COPY_PATTERN =
  /(这一页|本页|此页|这组|本组|排版|版式|模板|布局|页数|张照片|几张照片|照片数量|接下来|下面(?:将|会)|先排|再谈|占位|待补充|未命名|this page|the layout|this template)/i;

function validatePlanBundle(parsed, images = []) {
  const imageList = Array.isArray(images) ? images : [];
  const imageCount = Array.isArray(images) ? images.length : Number(images) || 0;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { reason: 'The AI provider did not return valid JSON.', detail: '回复不是 JSON 对象。' };
  }
  const plans = Array.isArray(parsed.plans) ? parsed.plans : [];
  if (!plans.length) {
    return { reason: 'The AI response did not include any plans.', detail: '缺少 plans 数组或 plans 为空。' };
  }
  let titledPages = 0;
  try {
  plans.forEach((plan, planIndex) => {
    const pages = Array.isArray(plan?.pages) ? plan.pages : [];
    if (!pages.length) {
      throw new PlanValidationError(
        `Plan ${planIndex + 1} had no usable pages.`,
        `第 ${planIndex + 1} 套方案没有 pages 页面数组。`,
      );
    }
    pages.forEach((page, pageIndex) => {
      const template = typeof page?.template === 'string' ? page.template.toLowerCase() : '';
      if (!AI_PAGE_TEMPLATES.has(template)) {
        throw new PlanValidationError(
          `Plan ${planIndex + 1} used an unknown page template: ${String(page?.template ?? '').slice(0, 20)}.`,
          `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页的 template「${String(page?.template ?? '').slice(0, 20)}」不在允许列表 cover|essay|folio|bleed|grid|diptych|contrast|panorama|mosaic|triptych|band|plate|stack|feature|contact|strip|quintet|hexa 内。`,
        );
      }
      const blueprint = AI_TEMPLATE_BLUEPRINT[template];
      if (Array.isArray(page?.frames)) {
        if (page.frames.length !== blueprint.frames.length) {
          throw new PlanValidationError(
            'The AI plan placed the wrong number of photos on a page.',
            `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页是 ${template}，需要 ${blueprint.frames.length} 个画框，现在给了 ${page.frames.length} 个。`,
          );
        }
        const bySlot = new Map();
        page.frames.forEach((frame) => {
          const slot = typeof frame?.slot === 'string' ? frame.slot.trim() : '';
          if (!blueprint.frames.some((entry) => entry.slot === slot) || bySlot.has(slot)) {
            throw new PlanValidationError(
              `Plan ${planIndex + 1} used an unknown frame slot.`,
              `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页的 slot「${slot}」不在 ${template} 的画框列表内。`,
            );
          }
          const assetIndex = frame?.assetIndex;
          if (
            !Number.isInteger(assetIndex) ||
            assetIndex < 0 ||
            (Number.isFinite(imageCount) && imageCount > 0 && assetIndex >= imageCount)
          ) {
            throw new PlanValidationError(
              'The AI plan referenced a photo that is not selected.',
              `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页引用了不存在的照片编号。`,
            );
          }
          const image = imageList[assetIndex];
          const frameAspect = blueprint.frames.find((entry) => entry.slot === slot)?.aspect ?? 1;
          if (image?.width && image?.height) {
            const imageAspect = image.width / image.height;
            // With `cover`, a landscape photo in a very tall frame can only show
            // a narrow strip; scaling up makes it worse. The model must pick a
            // compatible photo or template instead of cropping the subject out.
            if (frameAspect < 0.55 && imageAspect > 1.35) {
              throw new PlanValidationError(
                'The AI plan put a landscape photo in a very tall frame.',
                `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页的 ${slot} 画框很窄很高，却放了横向照片（比例 ${imageAspect.toFixed(2)}）。请换一张竖向照片，或改用 cover/folio/grid 等横向友好的版式。`,
              );
            }
            if (frameAspect > 1.4 && imageAspect < 0.8) {
              throw new PlanValidationError(
                'The AI plan put a portrait photo in a very wide frame.',
                `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页的 ${slot} 画框很宽很扁，却放了竖向照片（比例 ${imageAspect.toFixed(2)}）。请换一张横向照片，或改用 diptych/folio 等竖向友好的版式。`,
              );
            }
          }
          bySlot.set(slot, { assetIndex, crop: normalizeAiCrop(frame.crop) });
        });
        for (const entry of blueprint.frames) {
          if (!bySlot.has(entry.slot)) {
            throw new PlanValidationError(
              `Plan ${planIndex + 1} left a frame empty.`,
              `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页缺少 ${entry.slot} 画框。`,
            );
          }
        }
        page.assetIndexes = blueprint.frames.map((entry) => bySlot.get(entry.slot).assetIndex);
        page.crops = Object.fromEntries(
          blueprint.frames.map((entry) => [entry.slot, bySlot.get(entry.slot).crop]),
        );
      }
      const title = typeof page?.title === 'string' ? page.title.trim() : '';
      if (title) {
        titledPages += 1;
      }
      const metaField = ['title', 'kicker', 'deck', 'body', 'caption'].find(
        (field) => typeof page?.[field] === 'string' && META_COPY_PATTERN.test(page[field]),
      );
      if (metaField) {
        throw new PlanValidationError(
          'The AI wrote about the layout instead of the photos.',
          `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页的 ${metaField} 写成了关于排版/页数/照片数量的说明：「${String(page[metaField]).slice(0, 40)}」。请改写为照片里的具体内容，不要描述版式或制作过程。`,
        );
      }
      page.theme = normalizePlanTheme(page?.theme);
      if (!Array.isArray(page.assetIndexes)) {
        throw new PlanValidationError(
          `Plan ${planIndex + 1} had a page without photo references.`,
          `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页缺少 assetIndexes 数组。`,
        );
      }
      const expectedCapacity = AI_PAGE_CAPACITY[template];
      if (page.assetIndexes.length !== expectedCapacity) {
        throw new PlanValidationError(
          'The AI plan placed the wrong number of photos on a page.',
          `第 ${planIndex + 1} 套方案第 ${pageIndex + 1} 页是 ${template}，必须正好放 ${expectedCapacity} 张照片，现在放了 ${page.assetIndexes.length} 张。`,
        );
      }
    });

    // The client already appends dedicated filler pages for selected photos
    // the model did not place. Requiring every photo here made large
    // selections (30-50 photos) impossible to satisfy within the 10-page
    // limit, so valid first answers were discarded and retried until timeout.
    // Only reject a plan that references no selected photo at all.
    if (Number.isFinite(imageCount) && imageCount > 0) {
      const used = new Set();
      pages.forEach((page) => {
        if (Array.isArray(page?.assetIndexes)) {
          page.assetIndexes.forEach((index) => {
            if (Number.isInteger(index) && index >= 0 && index < imageCount) {
              used.add(index);
            }
          });
        }
      });
      if (used.size === 0) {
        throw new PlanValidationError(
          'The AI plan did not reference any selected photo.',
          `第 ${planIndex + 1} 套方案没有引用任何选中的照片。请重新分配 assetIndexes。`,
        );
      }
    }
  });
  } catch (error) {
    if (error instanceof PlanValidationError) {
      return { reason: error.reason, detail: error.detail };
    }
    throw error;
  }
  if (titledPages === 0) {
    return {
      reason: 'The AI response had no page titles.',
      detail: '所有页面都没有标题。请为每页写贴合该页照片的具体标题，不能为空。',
    };
  }
  return null;
}

class PlanValidationError extends Error {
  constructor(reason, detail) {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

async function readJsonFile(filename, fallback) {
  try {
    return JSON.parse(await fs.readFile(filename, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return clone(fallback);
    }
    throw error;
  }
}

// One queue per file. Concurrent provider-stat updates used to share a single
// `${file}.tmp` path, so two writers could clobber each other and leave the
// JSON with a duplicated closing brace.
const jsonWriteQueues = new Map();

async function writeJsonFileNow(filename, value) {
  const tempFile = `${filename}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tempFile, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.chmod(tempFile, 0o600);
    await fs.rename(tempFile, filename);
  } finally {
    await fs.rm(tempFile, { force: true }).catch(() => {});
  }
}

function writeJsonFile(filename, value) {
  const previous = jsonWriteQueues.get(filename) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => writeJsonFileNow(filename, value));
  jsonWriteQueues.set(filename, next);
  void next.finally(() => {
    if (jsonWriteQueues.get(filename) === next) {
      jsonWriteQueues.delete(filename);
    }
  }).catch(() => {});
  return next;
}

function currentDay() {
  return new Date().toISOString().slice(0, 10);
}


export function createAiStore({ dataRoot } = {}) {
  const aiDir = path.join(dataRoot, 'ai');
  const configFile = path.join(aiDir, 'config.json');
  const usageFile = path.join(aiDir, 'usage.json');
  const providerStatsFile = path.join(aiDir, 'provider-stats.json');
  let usageQueue = Promise.resolve();

  async function ensureAiDirectory() {
    await fs.mkdir(aiDir, { recursive: true, mode: 0o700 });
    await fs.chmod(aiDir, 0o700);
  }

function providerScore(stats) {
  if (!stats) {
    // Never measured: neutral, so measured-fast providers go first and
    // measured-failing ones go last.
    return 60_000;
  }
  if (stats.successes > 0) {
    const average = stats.totalLatencyMs / stats.successes;
    // A provider whose last attempt failed goes behind a healthy one with a
    // similar latency; one success restores it to the front.
    return average + (stats.lastOk === false ? 30_000 : 0);
  }
  if (stats.failures > 0) {
    return 120_000;
  }
  return 60_000;
}

async function readProviderStats() {
  await ensureAiDirectory();
  try {
    const parsed = await readJsonFile(providerStatsFile, { providers: {} });
    return parsed && typeof parsed === 'object' ? parsed : { providers: {} };
  } catch {
    // Corrupt telemetry must never disable AI arrangement. Start fresh; the
    // next write replaces the file.
    return { providers: {} };
  }
}

async function recordProviderStat(providerId, { latencyMs = null, ok, corrected = false }) {
  if (!providerId) {
    return;
  }
  const stats = await readProviderStats();
  const providers = stats.providers ?? {};
  const entry = providers[providerId] ?? { successes: 0, failures: 0, totalLatencyMs: 0, corrections: 0 };
  if (ok) {
    entry.successes += 1;
    if (corrected) {
      entry.corrections = (entry.corrections ?? 0) + 1;
    }
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
      entry.totalLatencyMs += latencyMs;
      entry.lastLatencyMs = latencyMs;
    }
  } else {
    entry.failures += 1;
  }
  entry.lastOk = ok;
  entry.updatedAt = new Date().toISOString();
  providers[providerId] = entry;
  stats.providers = providers;
  await writeJsonFile(providerStatsFile, stats);
}

async function selectProviders(config) {
  const stats = await readProviderStats().catch(() => ({ providers: {} }));
  const known = stats.providers ?? {};
  return [...config.providers]
    .filter((provider) => provider.enabled && provider.apiKey)
    .map((provider) => {
      const entry = known[provider.id];
      const avgLatencyMs =
        entry && entry.successes > 0 ? entry.totalLatencyMs / entry.successes : null;
      return { provider, score: providerScore(entry), avgLatencyMs };
    })
    // The admin order is the operator's explicit preference. Telemetry only
    // breaks ties: a provider that answered a quick text ping first must not
    // jump ahead of the chosen primary for a 50-photo vision request.
    .sort(
      (a, b) =>
        a.provider.order - b.provider.order ||
        a.score - b.score ||
        a.provider.createdAt.localeCompare(b.provider.createdAt),
    );
}

  async function readConfig() {
    await ensureAiDirectory();
    return sanitizeConfig(await readJsonFile(configFile, DEFAULT_AI_CONFIG));
  }

  async function readAdminConfig() {
    const config = await readConfig();
    return {
      enabled: config.enabled,
      userTotalLimit: config.userTotalLimit,
      dailyLimit: config.dailyLimit,
      maxImages: config.maxImages,
      requestTimeoutMs: config.requestTimeoutMs,
      prompt: config.prompt,
      providers: config.providers.map(toAdminProvider),
    };
  }

  async function updateConfig(payload) {
    const current = await readConfig();
    const next = sanitizeConfig(payload, current);
    await ensureAiDirectory();
    await writeJsonFile(configFile, next);
    return readAdminConfig();
  }

  async function readUsage() {
    await ensureAiDirectory();
    return readJsonFile(usageFile, { users: {} });
  }

  function usageFor(usage, userId) {
    const record = usage.users?.[userId] ?? {};
    const day = currentDay();
    return {
      total: Number.isFinite(record.total) ? record.total : 0,
      daily: record.day === day && Number.isFinite(record.daily) ? record.daily : 0,
      day,
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
    };
  }

  async function getUserStatus(userId) {
    const [config, usage] = await Promise.all([readConfig(), readUsage()]);
    const record = usageFor(usage, userId);
    return {
      enabled: config.enabled && config.providers.some((provider) => provider.enabled && provider.apiKey),
      prompt: config.prompt,
      maxImages: config.maxImages,
      userTotalLimit: config.userTotalLimit,
      dailyLimit: config.dailyLimit,
      usage: {
        total: record.total,
        daily: record.daily,
        day: record.day,
      },
      remaining: {
        total: config.userTotalLimit > 0 ? Math.max(0, config.userTotalLimit - record.total) : null,
        daily: config.dailyLimit > 0 ? Math.max(0, config.dailyLimit - record.daily) : null,
      },
    };
  }

  async function readUsageForAdmin() {
    const usage = await readUsage();
    const records = usage.users && typeof usage.users === 'object' ? usage.users : {};
    const result = {};
    for (const userId of Object.keys(records)) {
      const record = usageFor(usage, userId);
      result[userId] = {
        total: record.total,
        daily: record.daily,
        day: record.day,
        updatedAt: record.updatedAt,
      };
    }
    return result;
  }

  async function setUserUsage(userId, payload = {}) {
    if (typeof userId !== 'string' || !userId.trim()) {
      throw createBadRequest('User ID is invalid.');
    }
    const total = sanitizeLimit(payload.total, 0, 100000);
    const daily = sanitizeLimit(payload.daily, 0, 10000);

    usageQueue = usageQueue.catch(() => {}).then(async () => {
      await ensureAiDirectory();
      const usage = await readUsage();
      usage.users = usage.users && typeof usage.users === 'object' ? usage.users : {};
      usage.users[userId] = {
        total,
        daily,
        day: currentDay(),
        updatedAt: new Date().toISOString(),
      };
      await writeJsonFile(usageFile, usage);
    });
    await usageQueue;
    return (await readUsageForAdmin())[userId] ?? null;
  }

  function recordUsage(userId) {
    usageQueue = usageQueue.catch(() => {}).then(async () => {
      await ensureAiDirectory();
      const usage = await readUsage();
      const day = currentDay();
      const previous = usageFor(usage, userId);
      usage.users = usage.users && typeof usage.users === 'object' ? usage.users : {};
      usage.users[userId] = {
        total: previous.total + 1,
        daily: previous.daily + 1,
        day,
        updatedAt: new Date().toISOString(),
      };
      await writeJsonFile(usageFile, usage);
    });
    return usageQueue;
  }

  async function assertQuota(userId) {
    const config = await readConfig();
    if (!config.enabled) {
      throw createAiError('AI arrangement is currently disabled.', 403, 'ai_disabled');
    }
    if (!config.providers.some((provider) => provider.enabled && provider.apiKey)) {
      throw createAiError('No AI provider is configured yet.', 503, 'ai_not_configured');
    }

    const usage = usageFor(await readUsage(), userId);
    if (config.userTotalLimit > 0 && usage.total >= config.userTotalLimit) {
      throw createAiError('You have used all AI arrangement credits for this account.', 429, 'ai_quota_exceeded');
    }
    if (config.dailyLimit > 0 && usage.daily >= config.dailyLimit) {
      throw createAiError('You have reached the daily AI arrangement limit. Try again tomorrow.', 429, 'ai_daily_limit');
    }

    return config;
  }

  function buildChatCompletionsUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return `${baseUrl}/chat/completions`;
  }
  const path = url.pathname.replace(/\/+$/, '');
  // Bare hosts (no path) follow the OpenAI convention: /v1/chat/completions.
  // Base URLs that already include a path (e.g. /v1, /v4, /api/v1) keep it and
  // only get the endpoint suffix, so existing configurations stay untouched.
  url.pathname = path ? `${path}/chat/completions` : '/v1/chat/completions';
  url.search = '';
  return url.toString();
}

function isOpenCodeGoProvider(provider) {
  try {
    const url = new URL(provider.baseUrl);
    return url.hostname === 'opencode.ai' && url.pathname.includes('/inference/go');
  } catch {
    return false;
  }
}

function buildProviderHeaders(provider, sessionId) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${provider.apiKey}`,
  };
  // OpenCode Go routes each conversation with this header and rejects
  // requests without it. Console pay-as-you-go keys do not need it.
  if (isOpenCodeGoProvider(provider)) {
    headers['User-Agent'] = 'finalfolio/1.0';
    headers['x-opencode-session'] = sessionId;
  }
  return headers;
}

async function callProvider(provider, messages, { timeoutMs = AI_TOTAL_BUDGET_MS, maxTokens = 8000, signal: externalSignal, sessionId = `finalfolio-${crypto.randomBytes(8).toString('hex')}` } = {}) {
  const controller = new AbortController();
  const startedAt = Date.now();
  const budgetMs = Math.max(15_000, timeoutMs);
  const firstContentMs = Math.min(AI_FIRST_CONTENT_TIMEOUT_MS, budgetMs);
  let phase = 'connecting';
  let receivedContent = false;
  let lastActivityAt = startedAt;
  let abortCause = null;

  const abortWith = (cause) => {
    abortCause = cause;
    controller.abort();
  };
  const hardStop = setTimeout(() => abortWith('budget'), budgetMs);
  const stallCheck = setInterval(() => {
    const idleFor = Date.now() - lastActivityAt;
    if (receivedContent ? idleFor > AI_IDLE_TIMEOUT_MS : idleFor > firstContentMs) {
      abortWith(receivedContent ? 'idle' : 'first-content');
    }
  }, 1_000);
  const forwardAbort = () => abortWith('caller');
  if (externalSignal) {
    if (externalSignal.aborted) {
      abortWith('caller');
    } else {
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  try {
    const response = await fetch(buildChatCompletionsUrl(provider.baseUrl), {
      method: 'POST',
      headers: buildProviderHeaders(provider, sessionId),
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: 0.6,
        max_tokens: maxTokens,
        stream: true,
        // Layout planning is structured output, not deep reasoning. Low effort
        // keeps 45-50 photo requests inside the job budget.
        ...(isOpenCodeGoProvider(provider) ? { reasoning_effort: 'low' } : {}),
      }),
      signal: controller.signal,
    });
    phase = 'receiving';
    lastActivityAt = Date.now();
    if (!response.ok) {
      const bodyText = await response.text();
      throw new Error(`HTTP ${response.status}: ${bodyText.slice(0, 300)}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      // Provider ignored `stream` and answered in one shot.
      const bodyText = await response.text();
      lastActivityAt = Date.now();
      const content = readChatContent(JSON.parse(bodyText));
      if (!content.trim()) {
        throw new Error('The AI provider returned an empty message.');
      }
      return { content, latencyMs: Date.now() - startedAt, sessionId };
    }
    if (!response.body) {
      throw new Error('The AI provider returned an empty response.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let raw = '';
    let content = '';
    let finishReason = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      lastActivityAt = Date.now();
      receivedContent = true;
      const piece = decoder.decode(value, { stream: true });
      raw += piece;
      buffer += piece;
      let newlineAt = buffer.indexOf('\n');
      while (newlineAt >= 0) {
        const line = buffer.slice(0, newlineAt).trim();
        buffer = buffer.slice(newlineAt + 1);
        newlineAt = buffer.indexOf('\n');
        if (!line || line.startsWith(':') || !line.startsWith('data:')) {
          continue;
        }
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          buffer = '';
          break;
        }
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        const choice = chunk?.choices?.[0];
        if (typeof choice?.delta?.content === 'string') {
          content += choice.delta.content;
        }
        if (typeof choice?.message?.content === 'string' && !content) {
          content = choice.message.content;
        }
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
      }
    }
    if (!content.trim()) {
      // Some relays label the stream as text/event-stream but write a plain
      // JSON body; recover it before giving up on the answer.
      const recovered = recoverChatContent(raw);
      content = recovered ?? '';
    }
    if (!content.trim()) {
      throw new Error(
        finishReason === 'length'
          ? `The provider stopped at the ${maxTokens} token limit before finishing the JSON.`
          : 'The AI provider returned an empty message.',
      );
    }
    return { content, latencyMs: Date.now() - startedAt, sessionId };
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (abortCause === 'caller') {
        throw error;
      }
      if (abortCause === 'first-content') {
        throw new Error(
          phase === 'receiving'
            ? `The provider accepted the request but sent no content for ${Math.round(firstContentMs / 1000)}s.`
            : `Timed out after ${Math.round(firstContentMs / 1000)}s.`,
        );
      }
      if (abortCause === 'idle') {
        throw new Error(`The provider stopped sending for ${Math.round(AI_IDLE_TIMEOUT_MS / 1000)}s.`);
      }
      throw new Error(`The provider did not finish within ${Math.round(budgetMs / 1000)}s.`);
    }
    throw error;
  } finally {
    clearTimeout(hardStop);
    clearInterval(stallCheck);
    externalSignal?.removeEventListener('abort', forwardAbort);
  }
}

/** Pull the assistant text out of a non-streaming chat completion payload. */
function readChatContent(payload) {
  const choice = payload?.choices?.[0];
  if (typeof choice?.message?.content === 'string') {
    return choice.message.content;
  }
  if (typeof payload?.content === 'string') {
    return payload.content;
  }
  return '';
}

/** Last-resort parse for providers that answer `stream` with a JSON body. */
function recoverChatContent(raw) {
  const value = String(raw ?? '').trim();
  if (!value || !value.includes('{')) {
    return null;
  }
  try {
    const parsed = JSON.parse(value);
    const content = readChatContent(parsed);
    return content.trim() ? content : null;
  } catch {
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const content = readChatContent(JSON.parse(value.slice(start, end + 1)));
        return content.trim() ? content : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

  async function testProvider({ providerId, provider }) {
    const config = await readConfig();
    const existing = providerId ? config.providers.find((entry) => entry.id === providerId) ?? null : null;
    const draft = sanitizeProvider(provider, existing);
    try {
      const result = await callProvider(
        draft,
        [
          { role: 'system', content: 'You are a connection test. Reply with exactly: OK' },
          { role: 'user', content: 'Reply with OK.' },
        ],
        // Reasoning models spend the first tokens on hidden reasoning, so a
        // tiny budget returns an empty message even on a healthy connection.
        { timeoutMs: Math.min(config.requestTimeoutMs, 45_000), maxTokens: 512 },
      );
      await recordProviderStat(draft.id, { latencyMs: result.latencyMs, ok: true });
      return {
        ok: true,
        message: result.content.trim().slice(0, 120),
        latencyMs: result.latencyMs,
        model: draft.model,
      };
    } catch (error) {
      await recordProviderStat(draft.id, { ok: false }).catch(() => {});
      throw createAiError(
        `AI connection failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        502,
        'ai_test_failed',
      );
    }
  }

  async function analyzeImages({ images }) {
    const config = await readConfig();
    if (!config.enabled) {
      throw createAiError('AI arrangement is currently disabled.', 403, 'ai_disabled');
    }
    if (!Array.isArray(images) || !images.length) {
      throw createBadRequest('Select at least one photo to analyse.');
    }
    if (images.length > 8) {
      throw createBadRequest('Analyse at most 8 photos at a time.');
    }

    let totalChars = 0;
    const normalized = images.map((image, index) => {
      const dataUrl = typeof image?.dataUrl === 'string' ? image.dataUrl : '';
      if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(dataUrl)) {
        throw createBadRequest('Every analysed photo must include a JPEG, PNG, or WebP thumbnail.');
      }
      if (dataUrl.length > MAX_THUMBNAIL_CHARS) {
        throw createBadRequest('An AI thumbnail is too large.');
      }
      totalChars += dataUrl.length;
      const width = Number.isFinite(image?.width) ? Math.round(image.width) : null;
      const height = Number.isFinite(image?.height) ? Math.round(image.height) : null;
      const name = typeof image?.name === 'string' ? image.name.slice(0, 120) : `Photo ${index + 1}`;
      return { index, name, width, height, dataUrl };
    });
    if (totalChars > 2_000_000) {
      throw createBadRequest('The selected photo thumbnails are too large for one analysis request.');
    }

    const prompt = `你是摄影画册编辑。请逐张查看照片，为每张输出可用于排版的分析。
只输出严格 JSON，不要 Markdown，不要解释：
{"profiles":[{"index":0,"description":"40-100字，具体描述主体、环境、光线和可用的叙事角度","tags":["场景:...","风格:...","颜色:...","画幅:竖"],"subject":{"x":50,"y":42,"width":34,"height":48},"aspect":0.75,"orientation":"portrait"}]}
- index 是照片编号，必须与输入一致。
- subject 是画面主体在缩略图中的包围盒，x/y 是左上角百分比，width/height 是宽高百分比，范围 0-100。
- aspect 是原图宽/高；orientation 只能是 landscape、portrait、square。
- tags 用 3-6 个短标签，覆盖场景、风格、颜色、画幅。
- 不要编造照片里没有的物种、人物或地点。`;

    const messages = [
      { role: 'system', content: prompt },
      {
        role: 'user',
        content: normalized.flatMap((image) => [
          {
            type: 'text',
            text: `图片 ${image.index}｜${image.name}${image.width && image.height ? `｜${image.width}×${image.height}` : ''}`,
          },
          { type: 'image_url', image_url: { url: image.dataUrl } },
        ]),
      },
    ];

    const providers = await selectProviders(config);
    if (!providers.length) {
      throw createAiError('No AI provider is configured yet.', 503, 'ai_not_configured');
    }

    const failures = [];
    for (const { provider } of providers) {
      try {
        const result = await callProvider(provider, messages, {
          timeoutMs: 90_000,
          maxTokens: 4_000,
        });
        const parsed = extractJson(result.content);
        const rawProfiles = Array.isArray(parsed?.profiles) ? parsed.profiles : [];
        const profiles = [];
        rawProfiles.forEach((profile) => {
          const index = profile?.index;
          if (!Number.isInteger(index) || index < 0 || index >= normalized.length) {
            return;
          }
          const description =
            typeof profile.description === 'string' ? profile.description.trim().slice(0, 800) : '';
          const tags = Array.isArray(profile.tags)
            ? profile.tags
                .filter((tag) => typeof tag === 'string')
                .map((tag) => tag.trim().slice(0, 40))
                .filter(Boolean)
                .slice(0, 8)
            : [];
          if (!description && !tags.length) {
            return;
          }
          const subject = profile.subject && typeof profile.subject === 'object'
            ? {
                x: Math.min(100, Math.max(0, Number(profile.subject.x) || 0)),
                y: Math.min(100, Math.max(0, Number(profile.subject.y) || 0)),
                width: Math.min(100, Math.max(1, Number(profile.subject.width) || 100)),
                height: Math.min(100, Math.max(1, Number(profile.subject.height) || 100)),
              }
            : undefined;
          profiles.push({
            index,
            description,
            tags,
            ...(subject ? { subject } : {}),
            ...(Number.isFinite(profile.aspect) ? { aspect: Number(profile.aspect) } : {}),
            ...(profile.orientation === 'landscape' || profile.orientation === 'portrait' || profile.orientation === 'square'
              ? { orientation: profile.orientation }
              : {}),
          });
        });
        if (!profiles.length) {
          throw new Error('The AI provider did not return usable photo profiles.');
        }
        await recordProviderStat(provider.id, { latencyMs: result.latencyMs, ok: true }).catch(() => null);
        return { profiles, providerName: provider.name };
      } catch (error) {
        await recordProviderStat(provider.id, { ok: false }).catch(() => null);
        failures.push(`${provider.name}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    throw createAiError(
      `All AI providers failed. ${failures.join(' | ').slice(0, 800)}`,
      502,
      'ai_all_providers_failed',
    );
  }

  async function generatePlans({ userId, images, prompt, existing, mode, scope }) {
    const config = await assertQuota(userId);
    if (!Array.isArray(images) || images.length === 0) {
      throw createBadRequest('Select at least one photo.');
    }
    if (images.length > config.maxImages) {
      throw createBadRequest(`Select no more than ${config.maxImages} photos.`);
    }

    let totalChars = 0;
    const normalizedImages = images.map((image, index) => {
      // Always send the thumbnail as visual ground truth. Existing analysis
      // (often imported from another service) can be wrong or belong to a
      // different photo, so it is auxiliary context only.
      const analysis = sanitizeImageAnalysis(image?.analysis);
      const profile = sanitizeImageProfile(image?.profile);
      const dataUrl = typeof image?.dataUrl === 'string' ? image.dataUrl : '';
      const hasDataUrl = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(dataUrl);
      if (!hasDataUrl && !profile && !analysis) {
        throw createBadRequest('Every AI image needs a thumbnail or a local profile.');
      }
      if (hasDataUrl) {
        if (dataUrl.length > MAX_THUMBNAIL_CHARS) {
          throw createBadRequest('An AI thumbnail is too large.');
        }
        totalChars += dataUrl.length;
      }
      return {
        index,
        name: typeof image?.name === 'string' ? image.name.slice(0, 120) : `Photo ${index + 1}`,
        width: Number.isFinite(image?.width) ? Math.round(image.width) : null,
        height: Number.isFinite(image?.height) ? Math.round(image.height) : null,
        dataUrl: hasDataUrl ? dataUrl : '',
        analysis,
        profile,
      };
    });
    if (totalChars > MAX_TOTAL_THUMBNAIL_CHARS) {
      throw createBadRequest('The selected photo thumbnails are too large for one AI request.');
    }

    const userPrompt = sanitizeText(prompt || config.prompt, 'AI prompt', 12000);
    const labeledImages = normalizedImages.map((image) => {
      const orientation =
        image.width && image.height
          ? image.width > image.height * 1.15
            ? '横向'
            : image.height > image.width * 1.15
              ? '竖向'
              : '近方形'
          : ''
      const dimensions =
        image.width && image.height ? `｜${image.width}×${image.height}${orientation ? `｜${orientation}` : ''}` : '';
      const analysisParts = [];
      if (image.profile?.description) {
        analysisParts.push(`本地分析：${image.profile.description}`);
      }
      if (image.profile?.tags.length) {
        analysisParts.push(`标签：${image.profile.tags.join('、')}`);
      }
      if (image.profile?.subject) {
        const subject = image.profile.subject;
        analysisParts.push(
          `主体框：x=${Math.round(subject.x)}% y=${Math.round(subject.y)}% w=${Math.round(subject.width)}% h=${Math.round(subject.height)}%`,
        );
      }
      if (image.analysis?.description) {
        analysisParts.push(`参考描述（可能不准确）：${image.analysis.description}`);
      }
      if (image.analysis?.tags.length) {
        analysisParts.push(`参考标签（可能不准确）：${image.analysis.tags.join('、')}`);
      }
      const label = `图片 ${image.index}｜${image.name}${dimensions}${image.dataUrl ? '' : '｜无缩略图，使用本地档案'}${analysisParts.length ? `｜${analysisParts.join('；')}` : ''}`;
      return {
        label,
        dataUrl: image.dataUrl,
      };
    });
    const profilesOnly = labeledImages.every((image) => !image.dataUrl);
    const listIntro = profilesOnly
      ? `请根据以下 ${normalizedImages.length} 张照片的本地分析档案设计排版。标签中的编号就是 assetIndexes 使用的编号。档案来自此前的视觉分析，包含主体框和画幅；请据此安排画框、裁切和文字，不要编造档案里没有的物种、人物或地点。`
      : `请逐张查看以下 ${normalizedImages.length} 张照片。标签与图片交替出现，标签中的编号就是 assetIndexes 使用的编号。缩略图是视觉事实来源；本地档案和既有分析只作为辅助，不能直接照抄其中的物种、人物或物体名称。`;
    const existingGuide = buildExistingLayoutGuide(existing, mode, scope);
    const messages = [
      {
        role: 'system',
        content: `${userPrompt}\n\n${AI_LAYOUT_GUIDE}\n\n${buildPageBudgetInstruction(normalizedImages.length)}${
          existingGuide ? `\n\n${existingGuide}` : ''
        }`,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: listIntro },
          ...labeledImages.flatMap((image) => [
            { type: 'text', text: image.label },
            ...(image.dataUrl ? [{ type: 'image_url', image_url: { url: image.dataUrl } }] : []),
          ]),
        ],
      },
    ];

    // Try the providers that have answered fastest first. The admin connection
    // tests and earlier generations both feed this ordering, so a slow relay
    // sinks to the back instead of blocking the pool.
    const providers = await selectProviders(config);
    if (!providers.length) {
      throw createAiError('No AI provider is configured yet.', 503, 'ai_not_configured');
    }

    const failures = [];
    // Hedged race: the next provider starts on a timer (or immediately when the
    // previous one fails); the first complete answer wins and the rest abort.
    // One wall-clock budget bounds the whole generation (the client polls for
    // five minutes); inside it every provider streams with its own stall
    // budgets, so "still generating" is never mistaken for "connection dead".
    const totalBudgetMs = Math.max(
      60_000,
      Math.min(config.requestTimeoutMs || AI_TOTAL_BUDGET_MS, AI_TOTAL_BUDGET_MS),
    );
    // Large vision jobs legitimately take 2-3 minutes. Starting a backup at
    // 100s made a fast text-oriented relay race ahead of the chosen primary
    // and doubled cost. Give big selections 75% of the budget before hedging.
    const hedgeMs =
      normalizedImages.length > 24
        ? Math.max(120_000, Math.floor(totalBudgetMs * 0.75))
        : Math.max(30_000, Math.min(AI_SLOW_PROVIDER_HEDGE_MS, Math.floor(totalBudgetMs / 2)));
    const deadlineAt = Date.now() + totalBudgetMs;
    const remainingBudgetMs = () => Math.max(15_000, deadlineAt - Date.now());

    // One self-correction round: a transport-level success with an unusable
    // answer (bad JSON, no plans, unknown template) is worth one short retry
    // against the same provider with the error and its own answer attached,
    // instead of throwing away a generation that already cost 60-90 seconds.
    const attemptAnswer = async (provider, result, providerController) => {
      let parsed = null;
      let invalid = null;
      try {
        parsed = extractJson(result.content);
      } catch (error) {
        invalid = {
          reason: error instanceof Error ? error.message : 'The AI provider did not return valid JSON.',
          detail: '回复不是合法 JSON，可能被截断或混入了解释文字。',
        };
      }
      if (!invalid) {
        invalid = validatePlanBundle(parsed, normalizedImages);
      }
      let corrected = false;
      if (invalid) {
        const fixed = await callProvider(
          provider,
          [
            ...messages,
            { role: 'assistant', content: result.content.slice(0, 8_000) },
            {
              role: 'user',
              content:
                `你上一条回复无法使用：${invalid.detail}\n` +
                '请重新输出一份完整、严格符合系统要求的 JSON：必须包含非空 plans 数组，' +
                '每页 template 只能在 cover|essay|folio|bleed|grid|diptych|contrast|panorama|mosaic|triptych|band|plate|stack|feature|contact|strip|quintet|hexa 中选择，' +
                'theme 只能使用给定纸色，assetIndexes 必须是数组。只输出 JSON 本身，不要 Markdown，不要解释。',
            },
          ],
          {
            timeoutMs: remainingBudgetMs(),
            maxTokens: 32_000,
            signal: providerController.signal,
            sessionId: result.sessionId,
          },
        );
        parsed = extractJson(fixed.content);
        const stillInvalid = validatePlanBundle(parsed, normalizedImages);
        if (stillInvalid) {
          throw new Error(stillInvalid.reason);
        }
        corrected = true;
      }
      await recordProviderStat(provider.id, {
        latencyMs: result.latencyMs,
        ok: true,
        corrected,
      }).catch(() => null);
      return { provider, parsed };
    };

    const winner = await new Promise((resolve) => {
      let settled = false;
      let nextToStart = 0;
      let finishedCount = 0;
      const controllers = [];
      const timers = [];
      const finish = (value) => {
        if (settled) {
          return;
        }
        settled = true;
        timers.forEach((timer) => clearTimeout(timer));
        controllers.forEach((controller) => controller.abort());
        resolve(value);
      };
      const launchNext = () => {
        if (settled || nextToStart >= providers.length) {
          return;
        }
        const index = nextToStart;
        nextToStart += 1;
        const { provider } = providers[index];
        const controller = new AbortController();
        controllers.push(controller);
        callProvider(provider, messages, {
          timeoutMs: remainingBudgetMs(),
          maxTokens: 32_000,
          signal: controller.signal,
        })
          .then((result) => attemptAnswer(provider, result, controller))
          .then((value) => finish(value))
          .catch(async (error) => {
            finishedCount += 1;
            if (!settled && !controller.signal.aborted) {
              await recordProviderStat(provider.id, { ok: false }).catch(() => null);
              failures.push(
                `${provider.name}: ${error instanceof Error ? error.message : 'Unknown error'}`,
              );
            }
            if (settled) {
              return;
            }
            if (finishedCount >= providers.length) {
              finish(null);
              return;
            }
            launchNext();
          });
      };
      launchNext();
      // Slow-provider hedge: past the fastest healthy latency in the stats the
      // next interface runs in parallel rather than waiting out a stall.
      providers.forEach((_provider, index) => {
        if (index === 0) {
          return;
        }
        timers.push(
          setTimeout(() => {
            if (nextToStart <= index) {
              nextToStart = index;
              launchNext();
            }
          }, Math.min(index * hedgeMs, Math.max(hedgeMs, totalBudgetMs - 45_000))),
        );
      });
      timers.push(setTimeout(() => finish(null), totalBudgetMs));
    });

    if (winner) {
      await recordUsage(userId);
      return {
        ...winner.parsed,
        providerName: winner.provider.name,
        prompt: userPrompt,
      };
    }

    throw createAiError(
      `All AI providers failed. ${failures.join(' | ').slice(0, 800)}`,
      502,
      'ai_all_providers_failed',
    );
  }

  const COPY_FIELD_LIMITS = { kicker: 48, title: 120, deck: 220, body: 1200, caption: 220 };
  // Copy output grows with the page count (a 24-page batch is thousands of
  // tokens), so a flat timeout either cut off healthy generations or let one
  // hung provider block the whole pool. The budget scales with the answer and
  // is capped; the request runs as a job, so nothing here races a proxy limit.
  const copyTimeoutMs = (pageCount) => Math.min(150_000, 45_000 + Math.max(1, pageCount) * 5_000);

  /**
   * The real budget of one field on one page: the global field limit capped by
   * what that template's text box can hold. A 1200-character body budget means
   * nothing on a page whose body box fits ~150 characters — the text would be
   * clipped on paper anyway, so the model is told the smaller number and the
   * answer is cut to it.
   */
  function copyFieldBudget(page, field) {
    const global = COPY_FIELD_LIMITS[field];
    if (!Number.isFinite(global)) {
      return 0;
    }
    const perTemplate = Number(COPY_LAYOUT_FACTS[page.template]?.text?.[field]);
    return Number.isFinite(perTemplate) && perTemplate > 0 ? Math.min(global, perTemplate) : global;
  }

  /** Cut to the budget, preferring the last full sentence so nothing reads truncated mid-clause. */
  function clampToBudget(value, limit) {
    if (value.length <= limit) {
      return value;
    }
    const cut = value.slice(0, limit);
    const stops = ['。', '！', '？', '!', '?', '；', ';', '\n'];
    const lastStop = Math.max(...stops.map((stop) => cut.lastIndexOf(stop)));
    if (lastStop >= Math.floor(limit * 0.6)) {
      return cut.slice(0, lastStop + 1).trim();
    }
    return cut;
  }

  function validatePageCopy(parsed, pages) {
    const list = Array.isArray(parsed?.pages) ? parsed.pages : null;
    if (!list || list.length === 0) {
      throw new Error('The AI did not return page copy.');
    }

    return pages.map((page, index) => {
      const source = list[index] && typeof list[index] === 'object' ? list[index] : {};
      const row = {};
      for (const field of page.fields) {
        const limit = copyFieldBudget(page, field);
        const value = typeof source[field] === 'string' ? source[field].trim() : '';
        row[field] = clampToBudget(value, limit);
      }
      return row;
    });
  }

  function copyDescribesLayout(copy) {
    return copy.some((row) =>
      Object.values(row).some((value) => typeof value === 'string' && value && META_COPY_PATTERN.test(value)),
    );
  }

  /** Last resort: drop the offending sentences instead of shipping meta copy. */
  function stripLayoutSentences(copy) {
    return copy.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([field, value]) => [
          field,
          typeof value === 'string'
            ? value
                .split(/(?<=[。！？!?；;\n])/)
                .filter((sentence) => !META_COPY_PATTERN.test(sentence))
                .join('')
                .trim()
            : value,
        ]),
      ),
    );
  }

  /**
   * One line describing how a page is actually built: every image box in
   * millimetres with its share of the content canvas and its shape, the real
   * character budget of each text field, and which photo sits in which frame.
   * This is the information the model cannot infer from a template name.
   */
  function describeCopyLayout(page) {
    const facts = COPY_LAYOUT_FACTS[page.template];
    const frameText = page.frames
      .map((frame, index) => {
        const fact = facts?.frames?.find((entry) => entry.slot === frame.slot) ?? facts?.frames?.[index];
        const shape = fact ? `，${describeFrameAspect(fact.aspect)}` : '';
        const share = Math.round(frame.share * 100);
        return `${frame.slot} ${frame.w}×${frame.h}mm${share > 0 ? `（约占内容区 ${share}%）` : ''}${shape}`;
      })
      .join('，');
    const budgets = page.fields.map((field) => `${field} ≤ ${copyFieldBudget(page, field)} 字`).join('，');
    const placement = page.photos
      .map((photo, index) => `${index + 1}号 → ${photo.slot || '图框'}`)
      .join('，');

    return [
      frameText ? `图框：${frameText}` : '',
      budgets ? `字数上限：${budgets}` : '',
      placement ? `照片落位：${placement}` : '',
    ]
      .filter(Boolean)
      .join('｜');
  }

  /**
   * Writes the copy for pages that are already laid out. Layout is the user's
   * decision here; the model only fills the text areas the template renders,
   * inside each field's length budget, using the page's photos as ground truth.
   */
  async function generatePageCopy({ userId, brief, pages }) {
    const config = await assertQuota(userId);
    if (!Array.isArray(pages) || pages.length === 0) {
      throw createBadRequest('Select at least one page.');
    }
    if (pages.length > 24) {
      throw createBadRequest('Write copy for at most 24 pages at once.');
    }

    let totalImageChars = 0;
    let copyImageCount = 0;
    const normalizedPages = pages.map((page, index) => {
      const photos = (Array.isArray(page?.photos) ? page.photos : []).slice(0, 4).map((photo) => {
        const rawDataUrl = typeof photo?.dataUrl === 'string' ? photo.dataUrl : '';
        let dataUrl =
          rawDataUrl &&
          rawDataUrl.length <= MAX_THUMBNAIL_CHARS &&
          /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(rawDataUrl)
            ? rawDataUrl
            : '';
        if (dataUrl && copyImageCount >= MAX_COPY_IMAGES) {
          dataUrl = '';
        }
        if (dataUrl) {
          copyImageCount += 1;
          totalImageChars += dataUrl.length;
        }
        return {
          name: typeof photo?.name === 'string' ? photo.name.slice(0, 80) : '',
          description: typeof photo?.description === 'string' ? photo.description.slice(0, 300) : '',
          tags: Array.isArray(photo?.tags) ? photo.tags.slice(0, 8).map((tag) => String(tag).slice(0, 24)) : [],
          slot: typeof photo?.slot === 'string' ? photo.slot.slice(0, 24) : '',
          dataUrl,
        };
      });

      return {
        index,
        label: typeof page?.label === 'string' ? page.label.slice(0, 60) : `Page ${index + 1}`,
        template: typeof page?.template === 'string' ? page.template.slice(0, 40) : '',
        templateLabel: typeof page?.templateLabel === 'string' ? page.templateLabel.slice(0, 40) : `Page ${index + 1}`,
        slotCount: Number.isFinite(page?.slotCount) ? Math.max(1, Math.min(4, Math.round(page.slotCount))) : 1,
        fields: (Array.isArray(page?.fields) ? page.fields : ['title']).filter((field) => field in COPY_FIELD_LIMITS),
        frames: sanitizeCopyFrames(page?.frames),
        photos,
      };
    });

    if (totalImageChars > MAX_TOTAL_THUMBNAIL_CHARS) {
      throw createBadRequest('The selected photo thumbnails are too large for one AI request.');
    }

    const briefText = sanitizeText(brief, 'Brief', 2000, { allowEmpty: true });
    const hasImages = normalizedPages.some((page) => page.photos.some((photo) => photo.dataUrl));
    normalizedPages.forEach((page) => {
      page.layout = describeCopyLayout(page);
    });
    const fieldGuide = normalizedPages
      .map(
        (page) =>
          `第 ${page.index + 1} 页（${page.templateLabel}，${page.slotCount} 张图）：${page.layout}`,
      )
      .join('\n');

    const systemPrompt =
      '你是一位中文图片杂志编辑，为已经排好版的页面撰写文案，让整本读起来像同一个作者写的。\n' +
      '硬性要求：\n' +
      '1. 每一句都必须落在照片里能看到的具体内容上：物体、人物、动作、材质、光线、颜色、天气、空间关系。\n' +
      '2. 严禁描写排版、版式、模板、页数、照片数量、占位或编辑流程；不要出现“这一页”“本页”“这组”“这几张”“接下来”“先……再……”“最后”这类元叙述。你写的是照片，不是制作过程。\n' +
      '3. 不要编造照片里没有的人名、地名、机构名、年份或事件；看不清就写可观察的细节。\n' +
      '4. 语气克制、具体、有画面感；避免“震撼”“绝美”“治愈”这类空泛形容词，不要用感叹号堆砌。\n' +
      '5. 各页之间不要重复同一句标题或同一段描述。\n' +
      '6. 严格遵守每一页的字段和字数上限；字段未列出的，返回空字符串。\n' +
      '7. 只输出 JSON，不要 Markdown，不要解释。格式：{"pages":[{"kicker":"","title":"","deck":"","body":"","caption":""}]}\n' +
      '8. pages 数组的长度和顺序必须与输入完全一致。\n' +
      '9. 每页给出的「图框」是照片在页面上的实际显示区域：毫米尺寸、占内容区的比例和形状（竖长条／竖幅／近方形／横幅）。文字要贴合照片在这个区域里的构图和留白：竖长条里的文字写短句，横幅里的文字可以展开，小格子（占比低于 20%）里的图注只写一两个短句。\n' +
      '10.「字数上限」是该处文字框真实能容纳的字数，超出的部分会被直接截断，宁可写短也不要写满；同一字段在不同页的上限可能不同，以每页给出的数字为准。\n' +
      '11.「照片落位」是照片在本页图框中的顺序。一页有多张照片时，文字必须按这个顺序和主次来写，并说明它们之间的关系。\n\n' +
      `【每页版面】\n${fieldGuide}`;

    const userContent = hasImages
      ? [
          {
            type: 'text',
            text:
              '下面是每一页的照片。文字标签给出照片名称、已有描述和标签，图片就是这张照片本身。' +
              '以图片为事实来源；已有描述仅供参考，可能不准确。' +
              (briefText ? `\n整本主题：${briefText}` : ''),
          },
          ...normalizedPages.flatMap((page) => [
            {
              type: 'text',
              text:
                `第 ${page.index + 1} 页｜${page.templateLabel}｜${page.slotCount} 张｜字段：${page.fields.join('、')}` +
                (page.layout ? `｜${page.layout}` : ''),
            },
            ...page.photos.flatMap((photo, photoIndex) => [
              {
                type: 'text',
                text:
                  `照片 ${photoIndex + 1}（图框 ${photo.slot || '—'}）：${photo.name || '未命名'}` +
                  (photo.description ? `｜描述：${photo.description}` : '') +
                  (photo.tags.length ? `｜标签：${photo.tags.join('、')}` : ''),
              },
              ...(photo.dataUrl ? [{ type: 'image_url', image_url: { url: photo.dataUrl } }] : []),
            ]),
          ]),
        ]
      : [
          {
            type: 'text',
            text:
              '下面是每页照片的名称、描述和标签。描述来自此前的视觉分析，请只依据这些信息写作。\n' +
              JSON.stringify(
                {
                  brief: briefText || '一本以照片为主的图片杂志。',
                  pages: normalizedPages.map((page) => ({
                    index: page.index,
                    template: page.templateLabel,
                    layout: page.layout,
                    photos: page.photos.map((photo) => ({
                      slot: photo.slot,
                      name: photo.name,
                      description: photo.description,
                      tags: photo.tags,
                    })),
                  })),
                },
                null,
                0,
              ),
          },
        ];

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ];

    const providers = await selectProviders(config);
    if (!providers.length) {
      throw createAiError('No AI provider is configured yet.', 503, 'ai_not_configured');
    }

    const failures = [];
    const timeoutMs = copyTimeoutMs(normalizedPages.length);
    for (const { provider } of providers) {
      try {
        const attemptStartedAt = Date.now();
        const result = await callProvider(provider, messages, {
          timeoutMs,
          maxTokens: 6000,
        });
        let copy = validatePageCopy(extractJson(result.content), normalizedPages);

        // Structured-output success is not enough: if the model talked about the
        // layout, make it look at the photos again before giving up. When the
        // attempt already spent its budget there is no time for a second round,
        // so the offending sentences are dropped instead of shipped.
        if (copyDescribesLayout(copy)) {
          if (Date.now() - attemptStartedAt < 60_000) {
            const corrected = await callProvider(
              provider,
              [
                ...messages,
                { role: 'assistant', content: result.content.slice(0, 4_000) },
                {
                  role: 'user',
                  content:
                    '你上一条回复写成了关于排版/页面的说明（出现“这一页”“排版”“几张照片”“接下来”等元叙述），与照片内容无关。' +
                    '请重写：只写照片里能看到的具体事物与场景，不要提版式、页数、照片数量或制作过程。仍然只输出 JSON，页面数量与顺序保持不变。',
                },
              ],
              { timeoutMs: Math.max(20_000, timeoutMs - (Date.now() - attemptStartedAt)), maxTokens: 6000 },
            );
            const second = validatePageCopy(extractJson(corrected.content), normalizedPages);
            copy = copyDescribesLayout(second) ? stripLayoutSentences(second) : second;
          } else {
            copy = stripLayoutSentences(copy);
          }
        }

        await recordProviderStat(provider.id, { latencyMs: result.latencyMs, ok: true }).catch(() => null);
        await recordUsage(userId);
        return { pages: copy, providerName: provider.name };
      } catch (error) {
        await recordProviderStat(provider.id, { ok: false }).catch(() => null);
        failures.push(`${provider.name}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    throw createAiError(
      `All AI providers failed. ${failures.join(' | ').slice(0, 800)}`,
      502,
      'ai_all_providers_failed',
    );
  }

  return {
    analyzeImages,
    ensureAiDirectory,
    generatePlans,
    generatePageCopy,
    getUserStatus,
    readAdminConfig,
    readUsageForAdmin,
    setUserUsage,
    testProvider,
    updateConfig,
  };
}
