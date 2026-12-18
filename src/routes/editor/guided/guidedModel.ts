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
  /** Width divided by height, when known. */
  aspect?: number;
};

export type AutoArrangeOptions = {
  /** Existing pages already sit before this run (so no cover opener here). */
  hasExistingPages?: boolean;
  /** Last template before this run, so the first new page does not repeat it. */
  lastTemplate?: TemplateId | null;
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

const DESCRIPTION_STOP_WORDS = new Set([
  'the', 'and', 'with', 'this', 'that', 'from', 'into', 'over', 'under', 'near',
  'seen', 'photo', 'image', 'shot', 'there', 'their', 'while', 'where', 'when',
  'have', 'has', 'was', 'were', 'are', 'for', 'its', 'his', 'her', 'she', 'him',
  'they', 'them', 'then', 'than', 'but', 'not', 'you', 'your', 'our', 'out',
  'off', 'onto', 'about', 'above', 'below', 'between', 'through', 'during',
  'before', 'after', 'again', 'very', 'just', 'also', 'one', 'two', 'three',
  'some', 'more', 'most', 'all', 'can', 'will', 'would', 'could', 'should',
]);

/** Lowercased keywords from a description (Latin words and CJK character bigrams). */
function descriptionTokens(description?: string): string[] {
  if (!description) {
    return [];
  }
  const text = description.toLowerCase();
  const tokens = new Set<string>();
  for (const word of text.match(/[a-z]{3,}/g) ?? []) {
    if (!DESCRIPTION_STOP_WORDS.has(word)) {
      tokens.add(word);
    }
  }
  for (const run of text.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length > 1 && run.length <= 6) {
      tokens.add(run);
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }
  return Array.from(tokens);
}

/**
 * Normalizes a photo's tags and description into searchable text snippets. The
 * AI profiles use namespaced tags such as `scene:harbour` or `colour:cool`, so
 * the suffix is also searchable as a plain word.
 */
function photoTagTokens(photo: AutoArrangePhoto): string[] {
  const tokens = new Set<string>();
  (photo.tags ?? []).forEach((rawTag) => {
    const tag = rawTag.trim().toLowerCase();
    if (!tag) {
      return;
    }
    tokens.add(tag);
    const separator = tag.indexOf(':');
    if (separator > 0 && separator < tag.length - 1) {
      tokens.add(tag.slice(separator + 1));
    }
  });
  descriptionTokens(photo.description).forEach((token) => tokens.add(token));
  return Array.from(tokens);
}

/** Coarse colour/tone bucket from the profile's tags and description. */
function photoTone(photo: AutoArrangePhoto, tokens: string[]): string | null {
  const colourTag = tokens.find((token) => /^colou?r[:-]/.test(token));
  if (colourTag) {
    return colourTag.replace(/^colou?r[:-]/, '') || colourTag;
  }
  const text = `${tokens.join(' ')} ${photo.description ?? ''} ${(photo.tags ?? []).join(' ')}`.toLowerCase();
  if (!text.trim()) {
    return null;
  }
  if (/cool|blue|teal|winter|night|moon|sea|ocean|冷|蓝|青|冬|夜|月|海|湖|雪/.test(text)) return 'cool';
  if (/warm|gold|yellow|orange|sunset|sunrise|amber|autumn|暖|金黄|黄|橙|日落|夕阳|黄昏|秋|火/.test(text)) return 'warm';
  if (/dark|shadow|black|low.?key|暗|黑|阴影|低调/.test(text)) return 'dark';
  if (/bright|pale|pastel|white|daylight|light|亮|白|浅|清新|晨|光/.test(text)) return 'bright';
  if (/vivid|vibrant|saturated|colorful|red|green|pink|purple|鲜艳|饱和|彩|红|绿|粉|紫/.test(text)) return 'vivid';
  if (/mono|grey|gray|black.?and.?white|黑白|灰|单色/.test(text)) return 'mono';
  return null;
}

function defaultAspect(orientation: PhotoOrientation | null): number {
  if (orientation === 'landscape') {
    return 1.5;
  }
  if (orientation === 'portrait') {
    return 1 / 1.5;
  }
  return 1;
}

type ArrangementProfile = {
  photo: AutoArrangePhoto;
  index: number;
  weights: Map<string, number>;
  norm2: number;
  tone: string | null;
  orientation: PhotoOrientation | null;
  aspect: number;
};

/**
 * Builds one bag-of-keywords profile per photo. Tokens are weighted by their
 * inverse document frequency across this set, so a tag shared by every photo
 * (for example `scene:test`) contributes almost nothing while a scene or
 * subject that distinguishes two photos counts strongly.
 */
function buildArrangementProfiles(photos: AutoArrangePhoto[]): ArrangementProfile[] {
  const tokenLists = photos.map((photo) => photoTagTokens(photo));
  const documentFrequency = new Map<string, number>();
  tokenLists.forEach((tokens) => {
    tokens.forEach((token) => {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    });
  });
  const total = Math.max(1, photos.length);
  return photos.map((photo, index) => {
    const weights = new Map<string, number>();
    let norm2 = 0;
    tokenLists[index].forEach((token) => {
      const frequency = documentFrequency.get(token) ?? 1;
      const weight = Math.max(0.25, Math.log((total + 1) / (frequency + 1)) + 0.35);
      weights.set(token, weight);
      norm2 += weight * weight;
    });
    const aspect =
      typeof photo.aspect === 'number' && Number.isFinite(photo.aspect) && photo.aspect > 0
        ? photo.aspect
        : defaultAspect(photo.orientation);
    return {
      photo,
      index,
      weights,
      norm2,
      tone: photoTone(photo, tokenLists[index]),
      orientation: photo.orientation,
      aspect,
    };
  });
}

function profileSimilarity(a: ArrangementProfile, b: ArrangementProfile): number {
  const [small, large] = a.weights.size <= b.weights.size ? [a, b] : [b, a];
  let dot = 0;
  small.weights.forEach((weight, token) => {
    const other = large.weights.get(token);
    if (other) {
      dot += weight * other;
    }
  });
  let similarity = a.norm2 > 0 && b.norm2 > 0 ? dot / Math.sqrt(a.norm2 * b.norm2) : 0;
  if (a.tone && b.tone && a.tone === b.tone) {
    similarity += 0.22;
  }
  if (a.orientation && b.orientation && a.orientation === b.orientation) {
    similarity += 0.1;
  }
  const aspectDifference = Math.abs(Math.log(a.aspect / b.aspect));
  if (aspectDifference < 0.2) {
    similarity += 0.06;
  } else if (aspectDifference < 0.45) {
    similarity += 0.03;
  }
  return similarity;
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

// Editorial weights for the auto-arrange planner.
const AUTO_ORIENTATION_WEIGHT = 1.25;
const AUTO_COHERENCE_WEIGHT = 1.15;
const AUTO_REPEAT_TEMPLATE_PENALTY = 1.15;
const AUTO_REPEAT_SIZE_PENALTY = 0.25;
const AUTO_OPENING_HERO_BONUS = 2.2;
const AUTO_OPENING_HERO_MIN_PHOTOS = 4;
// Net preference per page size: pairs and trios carry the rhythm, fours are
// useful when they fit the frames, single pages are reserved for an opener (or
// an odd remainder), and the five/six-photo contact-sheet grids are only a last
// resort instead of the default way to cram photos in.
const AUTO_SIZE_BONUS: Record<number, number> = {
  1: -1.4,
  2: 0.35,
  3: 0.55,
  4: 0.35,
  5: -1.8,
  6: -2.6,
};

type AutoWindowCandidate = {
  template: TemplateId;
  assetIds: string[];
  fit: number;
};
type AutoWindow = {
  size: number;
  hero: boolean;
  coherence: number;
  candidates: AutoWindowCandidate[];
};

/**
 * Greedy nearest-neighbour walk through the photos using weighted keyword
 * similarity, tone, orientation and aspect ratio. Starting from each distinct
 * visual group lets the planner compare several orders and keep the one whose
 * resulting pages are the most coherent.
 */
function orderFromStart(
  profiles: ArrangementProfile[],
  startIndex: number,
  similarity: (left: number, right: number) => number,
): ArrangementProfile[] {
  const remaining = profiles.filter((_, index) => index !== startIndex);
  const ordered = [profiles[startIndex]];
  while (remaining.length) {
    const last = ordered[ordered.length - 1];
    let pickIndex = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < remaining.length; index += 1) {
      const score = similarity(last.index, remaining[index].index);
      if (score > bestScore) {
        bestScore = score;
        pickIndex = index;
      }
    }
    ordered.push(remaining.splice(pickIndex, 1)[0]);
  }
  return ordered;
}

function pickOrderStarts(profiles: ArrangementProfile[]): number[] {
  const starts = [0];
  const seen = new Set<string>();
  for (let index = 0; index < profiles.length && starts.length < 6; index += 1) {
    if (starts.includes(index)) {
      continue;
    }
    const profile = profiles[index];
    const primaryTag =
      (profile.photo.tags ?? [])
        .map((tag) => tag.trim().toLowerCase())
        .find((tag) => tag && !/^colou?r/.test(tag)) ?? '';
    const key = `${primaryTag}|${profile.tone ?? ''}|${profile.orientation ?? ''}|${Math.round(profile.aspect * 2)}`;
    if (!seen.has(key)) {
      seen.add(key);
      starts.push(index);
    }
  }
  return starts;
}

function solveOrder(
  order: ArrangementProfile[],
  profiles: ArrangementProfile[],
  similarityMatrix: number[][],
  options: AutoArrangeOptions,
): { score: number; pages: GuidedAutoPage[] } | null {
  const total = order.length;
  const windowCandidates: AutoWindow[][] = Array.from({ length: total }, (): AutoWindow[] => []);
  for (let start = 0; start < total; start += 1) {
    for (let size = 1; size <= 6 && start + size <= total; size += 1) {
      const window = order.slice(start, start + size);
      let pairSum = 0;
      let pairs = 0;
      for (let left = 0; left < window.length; left += 1) {
        for (let right = left + 1; right < window.length; right += 1) {
          pairSum += similarityMatrix[window[left].index]?.[window[right].index] ?? 0;
          pairs += 1;
        }
      }
      const hero =
        start === 0 &&
        !options.hasExistingPages &&
        size === 1 &&
        total >= AUTO_OPENING_HERO_MIN_PHOTOS;
      const templates = templatesForSlotCount(size);
      const candidates =
        start === 0 && size === 1 && !options.hasExistingPages && !templates.includes('cover')
          ? ['cover' as TemplateId, ...templates]
          : start === 0 && size === 1 && !options.hasExistingPages
            ? ['cover' as TemplateId, ...templates.filter((template) => template !== 'cover')]
            : templates;
      const entries: AutoWindowCandidate[] = candidates.map((template) => {
        const arranged = arrangePhotosForTemplate(
          template,
          window.map((profile) => profile.photo),
        );
        return { template, assetIds: arranged.assetIds, fit: arranged.score };
      });
      windowCandidates[start].push({
        size,
        hero,
        coherence: pairs > 0 ? pairSum / pairs : 0,
        candidates: entries,
      });
    }
  }

  type DpState = { score: number; pages: GuidedAutoPage[] };
  const START_KEY = '__start__';
  const states: Array<Map<string, DpState>> = Array.from({ length: total + 1 }, () => new Map());
  states[0].set(options.lastTemplate ?? START_KEY, { score: 0, pages: [] });

  for (let index = 0; index < total; index += 1) {
    const bucket = states[index];
    if (!bucket.size) {
      continue;
    }
    for (const [lastKey, state] of bucket) {
      const lastTemplate = lastKey === START_KEY ? null : (lastKey as TemplateId);
      for (const window of windowCandidates[index]) {
        const nextIndex = index + window.size;
        for (const candidate of window.candidates) {
          let bonus = AUTO_SIZE_BONUS[window.size] ?? 0;
          if (window.hero) {
            bonus += AUTO_OPENING_HERO_BONUS;
          }
          let penalty = 0;
          if (lastTemplate) {
            if (lastTemplate === candidate.template) {
              penalty += AUTO_REPEAT_TEMPLATE_PENALTY;
            } else if (templateSlotCount(lastTemplate) === window.size) {
              penalty += AUTO_REPEAT_SIZE_PENALTY;
            }
          }
          const pageScore =
            candidate.fit * AUTO_ORIENTATION_WEIGHT +
            window.coherence * AUTO_COHERENCE_WEIGHT +
            bonus -
            penalty;
          const nextScore = state.score + pageScore;
          const nextPages = [...state.pages, { template: candidate.template, assetIds: candidate.assetIds }];
          const existing = states[nextIndex].get(candidate.template);
          if (
            !existing ||
            nextScore > existing.score + 1e-9 ||
            (Math.abs(nextScore - existing.score) <= 1e-9 && nextPages.length < existing.pages.length)
          ) {
            states[nextIndex].set(candidate.template, { score: nextScore, pages: nextPages });
          }
        }
      }
    }
  }

  let best: DpState | null = null;
  for (const state of states[total].values()) {
    if (
      !best ||
      state.score > best.score + 1e-9 ||
      (Math.abs(state.score - best.score) <= 1e-9 && state.pages.length < best.pages.length)
    ) {
      best = state;
    }
  }
  return best;
}

/**
 * Content-aware arrangement for "Arrange the rest".
 *
 * Each photo becomes a weighted keyword profile from its AI tags, description
 * and tone; a cosine-like similarity groups related scenes while orientation
 * and aspect ratio keep shapes compatible. Several cluster orderings are tried
 * and scored with a small dynamic program over page sizes and templates:
 * orientation fit decides which layout suits the photos, similarity keeps
 * pages coherent, the first page of a fresh folio can open spaciously on a
 * cover, consecutive pages avoid repeating the same template or density, and
 * five/six-photo grids are penalised instead of swallowing whole sets. The
 * planner therefore produces a varied editorial sequence — for example a hero
 * cover, a pair and a trio for six portraits — rather than cramming everything
 * into one maximum-capacity page.
 */
export function planAutoArrangePages(
  photos: AutoArrangePhoto[],
  options: AutoArrangeOptions = {},
): GuidedAutoPage[] {
  if (!photos.length) {
    return [];
  }
  const profiles = buildArrangementProfiles(photos);
  const similarityMatrix = profiles.map((left) =>
    profiles.map((right) => (left.index === right.index ? 1 : profileSimilarity(left, right))),
  );
  const similarity = (left: number, right: number) =>
    similarityMatrix[left]?.[right] ?? 0;
  const starts = pickOrderStarts(profiles);
  let best: { score: number; pages: GuidedAutoPage[] } | null = null;
  for (const start of starts) {
    const order = orderFromStart(profiles, start, similarity);
    const result = solveOrder(order, profiles, similarityMatrix, options);
    if (!result) {
      continue;
    }
    if (!best || result.score > best.score + 1e-9) {
      best = result;
    }
  }
  return best?.pages ?? [];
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
