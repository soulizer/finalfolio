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

export type GuidedPageSpec = {
  /** Studio-side identity so a page can be edited or removed in place. */
  id?: string;
  template: TemplateId;
  assetIds: string[];
  /** Optional chapter label; pages with the same label form a group. */
  section?: string;
};

/** One matched "photo set + container" pair; a combination holds several pages. */
export type GuidedGroup = {
  id: string;
  pages: GuidedPageSpec[];
};

export type GuidedPlan = {
  pages: GuidedPageSpec[];
};

export function templateSlotCount(template: TemplateId): number {
  return templateMeta[template]?.slots.length ?? 0;
}

/** Templates that hold exactly `photoCount` photos, best first. */
export function recommendTemplates(photoCount: number): TemplateId[] {
  if (!Number.isFinite(photoCount) || photoCount <= 0) {
    return [];
  }
  return (TEMPLATE_PREFERENCE[photoCount] ?? []).filter((template) => templateSlotCount(template) === photoCount);
}

/** Every built-in template that holds `photoCount` photos, preferred first. */
export function templatesForSlotCount(photoCount: number): TemplateId[] {
  const preferred = recommendTemplates(photoCount);
  const rest = (Object.keys(templateMeta) as TemplateId[]).filter(
    (template) => template !== 'custom' && templateSlotCount(template) === photoCount && !preferred.includes(template),
  );
  return [...preferred, ...rest];
}

export function bestTemplateFor(photoCount: number): TemplateId | null {
  return recommendTemplates(photoCount)[0] ?? null;
}

export function openingTemplateFor(photoCount: number): TemplateId | null {
  return OPENING_PREFERENCE[photoCount] ?? null;
}

/** Evenly split `total` photos across `pages`, bigger pages first. */
function balancedSizes(total: number, pages: number): number[] {
  if (pages <= 0) {
    return [];
  }
  const base = Math.floor(total / pages);
  const extra = total % pages;
  return Array.from({ length: pages }, (_, index) => base + (index < extra ? 1 : 0));
}

/** Greedy 6s, with a lone trailing photo folded into the previous page. */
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
 * Page-size combinations that consume every photo. This is O(n): the earlier
 * recursive version enumerated every composition and froze the tab once a
 * selection passed ~20 photos.
 *
 * Fewest pages first; then a balanced rhythm; then one extra page for a slower
 * read. 6 photos -> 6, 4+2, 3+3.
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
  return sizes.map((size) => bestTemplateFor(size)).filter((template): template is TemplateId => Boolean(template));
}

/** Total photos used by a set of matched groups. */
export function countGroupPhotos(groups: GuidedGroup[]): number {
  return groups.reduce(
    (total, group) => total + group.pages.reduce((sum, page) => sum + page.assetIds.length, 0),
    0,
  );
}

/**
 * Turns the guided plan into real pages, in reading order. The first page is
 * the cover by position; each template's slots are filled left to right with
 * the chosen photos, and missing slots stay empty so the editor can flag them.
 */
export function buildGuidedPages(
  plan: GuidedPlan,
  { createPageId, theme }: { createPageId: () => string; theme: PageThemeId },
): PageData[] {
  return plan.pages.map((spec) => {
    const slots = getPageSlotOrder({ template: spec.template, customTemplate: null });
    const slotMap = Object.fromEntries(slots.map((slot, index) => [slot, spec.assetIds[index] ?? null]));
    return createPageDraft(spec.template, createPageId(), {
      theme,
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
 * exists. Navigating back to the photos step and forward again used to
 * regenerate every page from scratch, which threw away the AI-written text and
 * the manual edits — and made people pay for the same generation twice.
 *
 * Only pages whose layout actually changed (a different template, or photos
 * moved between slots) start over; everything else keeps its text and its id so
 * the per-page "written by AI / edited" marks survive too.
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

  const previousBySignature = new Map(current.map((page) => [copyPageSignature(page), page]));
  const takenIds = new Set<string>();

  return fresh.map((page) => {
    const previous = previousBySignature.get(copyPageSignature(page));
    if (!previous) {
      return page;
    }
    const keepId = !takenIds.has(previous.id);
    if (keepId) {
      takenIds.add(previous.id);
    }
    return {
      ...page,
      id: keepId ? previous.id : page.id,
      kicker: previous.kicker,
      title: previous.title,
      deck: previous.deck,
      body: previous.body,
      caption: previous.caption,
    };
  });
}

export type PhotoOrientation = 'landscape' | 'portrait' | 'square';

export function photoOrientation(asset: { width?: number; height?: number } | null | undefined): PhotoOrientation | null {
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
 * frame (or the reverse) is what actually hurts. Without the negative weights
 * the ranking shuffled the editorial order even when nothing was wrong.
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

export type PageCopyField = 'kicker' | 'title' | 'deck' | 'body' | 'caption';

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
