import {
  createPageDraft,
  getPageSlotOrder,
  templateMeta,
  templateUsesBody,
  templateUsesDeck,
  templateUsesKicker,
} from '../../../editor/demoData';
import type { PageData, PageThemeId, TemplateId } from '../../../editor/types';

/**
 * Pure model behind the guided studio. Keeping the template maths here means
 * the UI stays a thin layer and the rules can be tested without a browser.
 */

export const GUIDED_STEPS = ['photos', 'copy'] as const;
export type GuidedStep = (typeof GUIDED_STEPS)[number];

/** Templates that can be generated from a photo count, in editorial order. */
const TEMPLATE_PREFERENCE: Record<number, TemplateId[]> = {
  1: ['folio', 'plate', 'overlay', 'poster', 'bleed', 'essay'],
  2: ['diptych', 'contrast', 'panorama', 'stack', 'cameo'],
  3: ['triptych', 'mosaic', 'feature', 'band'],
  4: ['grid', 'strip', 'contact'],
  5: ['quintet'],
  6: ['hexa'],
};

/**
 * Opening layouts by photo count. There is no separate cover step: the first
 * arranged page is the cover, so a fresh sequence simply starts with a layout
 * that reads as an opener (a full cover for one photo, a panorama for two).
 */
const OPENING_PREFERENCE: Record<number, TemplateId> = {
  1: 'cover',
  2: 'panorama',
};

/** One page in the guided studio plan, with its template and assigned photos. */
export type GuidedPageSpec = {
  /** Studio-side identity so a page can be edited or removed in place. */
  id?: string;
  /** The layout laying out this page's photos. */
  template: TemplateId;
  /** The photo IDs assigned to this page's slots, in canonical slot order. */
  assetIds: string[];
  /** Optional chapter label; pages with the same label form a group. */
  section?: string;
  /** Paper theme chosen in the style step. */
  theme?: PageThemeId;
};

/** The ordered list of arranged pages produced by the guided studio. */
export type GuidedPlan = GuidedPageSpec[];

export type PhotoOrientation = 'landscape' | 'portrait' | 'square';

/** Photo metadata used when picking layouts and arranging pages. */
export type AutoArrangePhoto = {
  id: string;
  orientation: PhotoOrientation | null;
  tags?: string[];
  description?: string;
};

/** A page planned by the studio before it gets a studio id. */
export type GuidedAutoPage = {
  template: TemplateId;
  assetIds: string[];
};

export function templateSlotCount(template: TemplateId): number {
  return templateMeta[template]?.slots.length ?? 0;
}

/** Templates that can hold `photoCount` photos, best first. */
export function recommendTemplates(photoCount: number): TemplateId[] {
  if (!Number.isFinite(photoCount) || photoCount <= 0) {
    return [];
  }
  return (TEMPLATE_PREFERENCE[photoCount] ?? []).filter(
    (template) => templateSlotCount(template) === photoCount,
  );
}

/** Even templates that hold `photoCount` photos, preferred first. */
export function templatesForSlotCount(photoCount: number): TemplateId[] {
  const preferred = recommendTemplates(photoCount);
  const rest = (Object.keys(templateMeta) as TemplateId[]).filter(
    (template) =>
      template !== 'custom' &&
      templateSlotCount(template) === photoCount &&
      !preferred.includes(template),
  );
  return [...preferred, ...rest];
}

/**
 * Templates offered when changing one page's layout: layouts that hold the
 * same number of photos come first (the best match), followed by every other
 * built-in layout so the user can still switch to a different rhythm.
 */
export function templatesForSwap(photoCount: number): TemplateId[] {
  const same = templatesForSlotCount(photoCount);
  const rest = (Object.keys(templateMeta) as TemplateId[])
    .filter((template) => template !== 'custom' && templateSlotCount(template) !== photoCount)
    .sort((left, right) => {
      const leftSize = templateSlotCount(left);
      const rightSize = templateSlotCount(right);
      if (leftSize !== rightSize) {
        return leftSize - rightSize;
      }
      const leftIndex = (TEMPLATE_PREFERENCE[leftSize] ?? []).indexOf(left);
      const rightIndex = (TEMPLATE_PREFERENCE[rightSize] ?? []).indexOf(right);
      return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex);
    });
  return [...same, ...rest];
}

export function bestTemplateFor(photoCount: number): TemplateId | null {
  return recommendTemplates(photoCount)[0] ?? null;
}

export function openingTemplateFor(photoCount: number): TemplateId | null {
  return OPENING_PREFERENCE[photoCount] ?? null;
}

function balancedSizes(total: number, pages: number): number[] {
  if (pages <= 0) {
    return [];
  }
  const base = Math.floor(total / pages);
  const extra = total % pages;
  return Array.from({ length: pages }, (_, index) => base + (index < extra ? 1 : 0));
}

function greedySizes(total: number): number[] {
  const sizes: number[] = [];
  let remaining = total;
  while (remaining > 0) {
    const size = Math.min(6, remaining);
    sizes.push(size);
    remaining -= size;
  }
  const last = sizes.length - 1;
  if (last > 0 && sizes[last] === 1) {
    sizes[last - 1] -= 1;
    sizes[last] = 2;
  }
  return sizes;
}

/**
 * Page-size combinations that consume every photo. Fewest pages first; then a
 * balanced rhythm; then one extra page for a slower read. 6 photos -> 6, 4+2, 3+3.
 */
export function suggestCombinations(photoCount: number, limit = 3): number[][] {
  const total = Math.floor(photoCount);
  if (!Number.isFinite(total) || total <= 0) {
    return [];
  }

  const pageCount = Math.ceil(total / 6);
  const results: number[][] = [];
  const seen = new Set<string>();
  const push = (sizes: number[]) => {
    if (!sizes.length || sizes.some((size) => size < 1 || size > 6)) {
      return;
    }
    if (sizes.reduce((sum, size) => sum + size, 0) !== total) {
      return;
    }
    const key = sizes.join(',');
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    results.push(sizes);
  };

  push(greedySizes(total));
  push(balancedSizes(total, pageCount));
  if (pageCount + 1 < total) {
    push(balancedSizes(total, pageCount + 1));
  }

  return results.slice(0, Math.max(1, limit));
}

/** Splits `assetIds` into page chunks for a combination such as [4, 2]. */
export function chunkAssets(assetIds: string[], sizes: number[]): string[][] {
  const chunks: string[][] = [];
  let cursor = 0;
  for (const size of sizes) {
    chunks.push(assetIds.slice(cursor, cursor + size));
    cursor += size;
  }
  return chunks;
}

export function templatesForSizes(sizes: number[]): TemplateId[] {
  return sizes
    .map((size) => bestTemplateFor(size))
    .filter((template): template is TemplateId => Boolean(template));
}

/**
 * Normalizes a photo's tags/description into simple text snippets. The AI
 * profiles use namespaced tags such as `scene:harbour` or `colour:cool`, so the
 * suffix is also searchable as a plain word.
 */
function photoTagTokens(photo: AutoArrangePhoto): string[] {
  const tokens: string[] = [];
  (photo.tags ?? []).forEach((rawTag) => {
    const tag = rawTag.trim().toLowerCase();
    if (!tag) {
      return;
    }
    tokens.push(tag);
    const separator = tag.indexOf(':');
    if (separator > 0 && separator < tag.length - 1) {
      tokens.push(tag.slice(separator + 1));
    }
  });
  return Array.from(new Set(tokens));
}

/** Coarse colour/tone bucket from the profile's tags and description. */
function photoTone(photo: AutoArrangePhoto, tokens: string[]): string | null {
  const colourTag = tokens.find((token) => /^colou?r[:-]/.test(token));
  if (colourTag) {
    return colourTag.replace(/^colou?r[:-]/, '') || colourTag;
  }
  const text = `${tokens.join(' ')} ${photo.description ?? ''}`.toLowerCase();
  if (!text.trim()) {
    return null;
  }
  if (/cool|blue|teal|winter|night|moon|sea|ocean/.test(text)) return 'cool';
  if (/warm|gold|yellow|orange|sunset|sunrise|amber|autumn/.test(text)) return 'warm';
  if (/dark|shadow|black|low.?key/.test(text)) return 'dark';
  if (/bright|pale|pastel|white|daylight|light/.test(text)) return 'bright';
  if (/vivid|vibrant|saturated|colorful|red|green|pink|purple/.test(text)) return 'vivid';
  if (/mono|grey|gray|black.?and.?white/.test(text)) return 'mono';
  return null;
}

function tokenAffinity(left: string[], right: string[]): number {
  if (!left.length || !right.length) {
    return 0;
  }
  const rightSet = new Set(right);
  let shared = 0;
  left.forEach((token) => {
    if (rightSet.has(token)) {
      shared += 1;
    }
  });
  return shared * 1.5 + (left[0] === right[0] ? 1.5 : 0);
}

/**
 * Orders photos so similar scenes, tones and orientations sit next to each
 * other. A greedy nearest-neighbour pass keeps the user's original order as the
 * tie-breaker and is O(n²) for a maximum of 50 photos.
 */
function orderPhotosForArrangement(photos: AutoArrangePhoto[]): AutoArrangePhoto[] {
  if (photos.length <= 1) {
    return [...photos];
  }
  const profiles = photos.map((photo) => ({
    photo,
    tokens: photoTagTokens(photo),
    tone: photoTone(photo, photoTagTokens(photo)),
  }));
  const remaining = [...profiles];
  const ordered: typeof profiles = [];
  ordered.push(remaining.splice(0, 1)[0]);
  while (remaining.length) {
    const last = ordered[ordered.length - 1];
    let pickIndex = 0;
    let bestScore = -Infinity;
    remaining.forEach((candidate, index) => {
      let score = tokenAffinity(last.tokens, candidate.tokens);
      if (last.tone && candidate.tone && last.tone === candidate.tone) {
        score += 1.2;
      }
      if (
        last.photo.orientation &&
        candidate.photo.orientation &&
        last.photo.orientation === candidate.photo.orientation
      ) {
        score += 0.9;
      }
      if (score > bestScore) {
        bestScore = score;
        pickIndex = index;
      }
    });
    ordered.push(remaining.splice(pickIndex, 1)[0]);
  }
  return ordered.map((entry) => entry.photo);
}

/**
 * Assigns photos to a template's slots, best orientation fit first. Extra
 * photos stay unused; slots without a photo stay incomplete. Returns the asset
 * order that matches the template's slot order.
 */
export function arrangePhotosForTemplate(
  template: TemplateId,
  photos: AutoArrangePhoto[],
): { assetIds: string[]; score: number } {
  const slots = TEMPLATE_SLOT_ORIENTATION[template] ?? [];
  const remaining = [...photos];
  const assetIds: string[] = [];
  let score = 0;
  for (const slot of slots) {
    if (!remaining.length) {
      break;
    }
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < remaining.length; index += 1) {
      const value = orientationScore(remaining[index].orientation, slot);
      if (value > bestScore) {
        bestScore = value;
        bestIndex = index;
      }
    }
    const [picked] = remaining.splice(bestIndex, 1);
    assetIds.push(picked.id);
    score += bestScore;
  }
  return { assetIds, score };
}

/**
 * Plans pages for a concrete size combination (for example [4, 2]) using each
 * chunk's orientation when ranking candidates.
 */
export function planPagesForSizes(sizes: number[], photos: AutoArrangePhoto[]): GuidedAutoPage[] {
  let cursor = 0;
  const pages: GuidedAutoPage[] = [];
  for (const size of sizes) {
    const chunk = photos.slice(cursor, cursor + size);
    cursor += size;
    if (!chunk.length) {
      continue;
    }
    const templates = templatesForSlotCount(size);
    const ranked = rankTemplatesForPhotos(
      templates,
      chunk.map((photo) => photo.orientation),
    );
    const template = ranked[0] ?? templates[0];
    if (!template) {
      continue;
    }
    const arranged = arrangePhotosForTemplate(template, chunk);
    pages.push({ template, assetIds: arranged.assetIds });
  }
  return pages;
}

/**
 * Orientation/metadata-aware arrangement for "Arrange the rest".
 *
 * Photos are first clustered by shared AI tags, tone and orientation so each
 * page groups related frames. A small dynamic program then chooses page sizes
 * and the best-fitting layout per page, balancing orientation fit against the
 * cost of adding another page. The result uses whatever layouts fit the
 * material (a landscape run becomes panorama spreads, portraits stay paired
 * in portrait frames, square sets fill grids) instead of forcing every photo
 * into the biggest container.
 */
export function planAutoArrangePages(photos: AutoArrangePhoto[]): GuidedAutoPage[] {
  if (!photos.length) {
    return [];
  }
  const ordered = orderPhotosForArrangement(photos);
  const byId = new Map(ordered.map((photo) => [photo.id, photo]));
  const total = ordered.length;
  const PAGE_COST = 2;
  const dp: Array<{ score: number; pages: GuidedAutoPage[] } | null> = Array.from(
    { length: total + 1 },
    () => null,
  );
  dp[0] = { score: 0, pages: [] };

  for (let index = 0; index < total; index += 1) {
    const base = dp[index];
    if (!base) {
      continue;
    }
    for (let size = 1; size <= 6 && index + size <= total; size += 1) {
      const window = ordered.slice(index, index + size);
      let bestTemplate: TemplateId | null = null;
      let bestArrangement: { assetIds: string[]; score: number } | null = null;
      for (const template of templatesForSlotCount(size)) {
        const arrangement = arrangePhotosForTemplate(template, window);
        if (!bestArrangement || arrangement.score > bestArrangement.score) {
          bestTemplate = template;
          bestArrangement = arrangement;
        }
      }
      if (!bestTemplate || !bestArrangement) {
        continue;
      }
      const candidate = {
        score: base.score + bestArrangement.score - PAGE_COST,
        pages: [
          ...base.pages,
          { template: bestTemplate, assetIds: bestArrangement.assetIds } as GuidedAutoPage,
        ],
      };
      const existing = dp[index + size];
      if (
        !existing ||
        candidate.score > existing.score + 1e-9 ||
        (Math.abs(candidate.score - existing.score) <= 1e-9 &&
          candidate.pages.length < existing.pages.length)
      ) {
        dp[index + size] = candidate;
      }
    }
  }

  const planned = dp[total]?.pages ?? [];
  // Break ties towards templates that have not been used on an earlier page,
  // so equivalent pages get some editorial variety without losing fit quality.
  const usage = new Map<TemplateId, number>();
  return planned.map((page) => {
    const pagePhotos = page.assetIds
      .map((id) => byId.get(id))
      .filter((photo): photo is AutoArrangePhoto => Boolean(photo));
    let bestTemplate = page.template;
    let bestArrangement: { assetIds: string[]; score: number } | null = null;
    let bestKey = -Infinity;
    for (const template of templatesForSlotCount(pagePhotos.length)) {
      const arrangement = arrangePhotosForTemplate(template, pagePhotos);
      const key = arrangement.score - (usage.get(template) ?? 0) * 0.75;
      if (key > bestKey + 1e-9) {
        bestKey = key;
        bestTemplate = template;
        bestArrangement = arrangement;
      }
    }
    usage.set(bestTemplate, (usage.get(bestTemplate) ?? 0) + 1);
    return {
      template: bestTemplate,
      assetIds: bestArrangement?.assetIds ?? page.assetIds,
    };
  });
}

/**
 * Turns the guided pages into real PageData[] in reading order. The first page
 * is the cover by position; each template's slots are filled left to right with
 * the chosen photos, and missing slots stay empty so the editor can flag them.
 */
export function buildGuidedPages(
  plan: GuidedPlan,
  { createPageId, theme }: { createPageId: () => string; theme: PageThemeId },
): PageData[] {
  return plan.map((spec) => {
    const slots = getPageSlotOrder({ template: spec.template, customTemplate: null });
    const slotMap = Object.fromEntries(
      slots.map((slot, index) => [slot, spec.assetIds[index] ?? null]),
    );
    return createPageDraft(spec.template, createPageId(), {
      theme: spec.theme ?? theme,
      slots: slotMap,
      section: spec.section,
    });
  });
}

/** Layout identity of a copy page: template plus the photo in every slot. */
function copyPageSignature(page: PageData): string {
  return `${page.template}::${getPageSlotOrder(page)
    .map((slot) => page.slots[slot] ?? '')
    .join('|')}`;
}

/**
 * Rebuilds the copy step from the plan while keeping the copy that already
 * exists. Navigating back to the photos step and forward again must not throw
 * away AI-written text and manual edits, and must not charge for the same
 * generation twice.
 *
 * Pages are matched by layout identity (template + photos per slot); only a
 * genuinely changed page starts over. Duplicate signatures are matched in
 * order so repeated layouts keep their own text. The chosen paper theme and
 * per-page status survive as well.
 */
export function mergeGuidedCopyPages(
  current: PageData[] | null,
  plan: GuidedPlan,
  { createPageId, theme }: { createPageId: () => string; theme: PageThemeId },
): PageData[] {
  const fresh = buildGuidedPages(plan, { createPageId, theme });
  if (!current?.length) {
    return fresh;
  }

  const previousBySignature = new Map<string, PageData[]>();
  current.forEach((page) => {
    const signature = copyPageSignature(page);
    const list = previousBySignature.get(signature);
    if (list) {
      list.push(page);
    } else {
      previousBySignature.set(signature, [page]);
    }
  });

  return fresh.map((page) => {
    const candidates = previousBySignature.get(copyPageSignature(page));
    const previous = candidates?.shift();
    if (!previous) {
      return page;
    }
    return {
      ...page,
      id: previous.id,
      theme: previous.theme ?? page.theme,
      kicker: previous.kicker,
      title: previous.title,
      deck: previous.deck,
      body: previous.body,
      caption: previous.caption,
    };
  });
}

export function photoOrientation(
  asset: { width?: number; height?: number } | null | undefined,
): PhotoOrientation | null {
  const width = Number(asset?.width) || 0;
  const height = Number(asset?.height) || 0;
  if (!width || !height) {
    return null;
  }
  if (width > height * 1.12) {
    return 'landscape';
  }
  if (height > width * 1.12) {
    return 'portrait';
  }
  return 'square';
}

/** Frame orientation per template, in slot order (mirrors the AI blueprint). */
const TEMPLATE_SLOT_ORIENTATION: Record<TemplateId, PhotoOrientation[]> = {
  cover: ['portrait'],
  essay: ['portrait'],
  folio: ['portrait'],
  plate: ['portrait'],
  overlay: ['portrait'],
  poster: ['portrait'],
  cameo: ['landscape', 'portrait'],
  bleed: ['portrait'],
  grid: ['square', 'square', 'square', 'square'],
  diptych: ['portrait', 'portrait'],
  contrast: ['landscape', 'portrait'],
  panorama: ['landscape', 'landscape'],
  stack: ['landscape', 'portrait'],
  mosaic: ['portrait', 'portrait', 'portrait'],
  triptych: ['portrait', 'portrait', 'portrait'],
  band: ['landscape', 'square', 'square'],
  feature: ['landscape', 'square', 'square'],
  contact: ['square', 'portrait', 'portrait', 'square'],
  strip: ['landscape', 'portrait', 'portrait', 'portrait'],
  quintet: ['portrait', 'portrait', 'portrait', 'portrait', 'portrait'],
  hexa: ['portrait', 'portrait', 'portrait', 'portrait', 'portrait', 'portrait'],
  custom: [],
};

/**
 * Only a real mismatch should move a layout: a match is worth a little, a
 * square photo works in any frame, and a landscape shot forced into a portrait
 * frame (or the reverse) is what actually hurts.
 */
function orientationScore(photo: PhotoOrientation | null, slot: PhotoOrientation): number {
  if (!photo) {
    return 0;
  }
  if (photo === slot) {
    return 2;
  }
  if (photo === 'square') {
    return 1;
  }
  if (slot === 'square') {
    return -1;
  }
  return -2;
}

/** Reorders layout candidates so a landscape set is offered landscape frames. */
export function rankTemplatesForPhotos(
  templates: TemplateId[],
  photos: Array<PhotoOrientation | null>,
): TemplateId[] {
  return [...templates]
    .map((template, index) => {
      const slots = TEMPLATE_SLOT_ORIENTATION[template] ?? [];
      let score = 0;
      photos.forEach((photo, photoIndex) => {
        score += orientationScore(photo, slots[photoIndex] ?? 'square');
      });
      return { template, index, score };
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.template);
}

/** Which copy fields the template actually renders, so AI text never lands in a hidden slot. */
export function copyFieldsForTemplate(template: TemplateId): PageCopyField[] {
  const fields: PageCopyField[] = ['title'];
  if (templateUsesKicker(template)) {
    fields.push('kicker');
  }
  if (templateUsesDeck(template)) {
    fields.push('deck');
  }
  if (templateUsesBody(template)) {
    fields.push('body');
  }
  fields.push('caption');
  return fields;
}

/** Page copy field type. */
export type PageCopyField = 'kicker' | 'title' | 'deck' | 'body' | 'caption';
