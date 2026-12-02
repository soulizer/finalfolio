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

export const GUIDED_STEPS = ['photos', 'cover', 'arrange', 'text'] as const;
export type GuidedStep = (typeof GUIDED_STEPS)[number];

/** Templates that can be generated from a photo count, in editorial order. */
const TEMPLATE_PREFERENCE: Record<number, TemplateId[]> = {
  1: ['folio', 'essay', 'cover'],
  2: ['diptych', 'panorama'],
  3: ['triptych', 'mosaic'],
  4: ['grid'],
};

/** Cover openers by photo count; a cover is usually one photo, two at most. */
const COVER_PREFERENCE: Record<number, TemplateId> = {
  1: 'cover',
  2: 'panorama',
  3: 'mosaic',
  4: 'grid',
};

/** Closing page: one quiet hero image, nothing louder. */
const ENDING_TEMPLATE: TemplateId = 'folio';

export type GuidedPageSpec = {
  template: TemplateId;
  assetIds: string[];
  /** Optional chapter label; pages with the same label form a group. */
  section?: string;
};

export type GuidedPlan = {
  cover: GuidedPageSpec | null;
  ending: GuidedPageSpec | null;
  pages: GuidedPageSpec[];
};

export const EMPTY_GUIDED_PLAN: GuidedPlan = { cover: null, ending: null, pages: [] };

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

export function bestTemplateFor(photoCount: number): TemplateId | null {
  return recommendTemplates(photoCount)[0] ?? null;
}

export function coverTemplateFor(photoCount: number): TemplateId | null {
  return COVER_PREFERENCE[photoCount] ?? null;
}

export function endingTemplate(): TemplateId {
  return ENDING_TEMPLATE;
}

function compositions(total: number, maxPart = 4): number[][] {
  const results: number[][] = [];
  const walk = (remaining: number, parts: number[]) => {
    if (remaining === 0) {
      results.push(parts);
      return;
    }
    for (let size = Math.min(maxPart, remaining); size >= 1; size -= 1) {
      walk(remaining - size, [...parts, size]);
    }
  };
  if (total > 0 && total <= 60) {
    walk(total, []);
  }
  return results;
}

/**
 * Page-size combinations that consume every photo, fewest pages first and
 * balanced before lopsided (so 6 -> 4+2, 3+3, 2+2+2; never 4+1+1 first).
 */
export function suggestCombinations(photoCount: number, limit = 3): number[][] {
  const seen = new Set<string>();
  const unique: number[][] = [];
  for (const parts of compositions(photoCount)) {
    const key = [...parts].sort((left, right) => right - left).join(',');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(parts);
  }

  const ones = (parts: number[]) => parts.filter((part) => part === 1).length;
  unique.sort(
    (left, right) =>
      left.length - right.length ||
      ones(left) - ones(right) ||
      right[0] - left[0] ||
      right.join(',').localeCompare(left.join(',')),
  );
  return unique.slice(0, Math.max(1, limit));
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

export function planCoverage(plan: GuidedPlan) {
  const placed = (plan.cover?.assetIds.length ?? 0) + (plan.ending?.assetIds.length ?? 0);
  const inPages = plan.pages.reduce((total, page) => total + page.assetIds.length, 0);
  return { placed: placed + inPages, pages: plan.pages.length + (plan.cover ? 1 : 0) + (plan.ending ? 1 : 0) };
}

export function planAssetIds(plan: GuidedPlan): string[] {
  const ids: string[] = [];
  const push = (spec: GuidedPageSpec | null) => {
    spec?.assetIds.forEach((id) => ids.push(id));
  };
  push(plan.cover);
  plan.pages.forEach(push);
  push(plan.ending);
  return ids;
}

/**
 * Turns the guided plan into real pages, in reading order: cover, chapters,
 * ending. Each template's slots are filled left to right with the chosen
 * photos; missing slots stay empty so the editor can flag them.
 */
export function buildGuidedPages(
  plan: GuidedPlan,
  { createPageId, theme }: { createPageId: () => string; theme: PageThemeId },
): PageData[] {
  const specs = [plan.cover, ...plan.pages, plan.ending].filter((spec): spec is GuidedPageSpec => Boolean(spec));

  return specs.map((spec) => {
    const slots = getPageSlotOrder({ template: spec.template, customTemplate: null });
    const slotMap = Object.fromEntries(slots.map((slot, index) => [slot, spec.assetIds[index] ?? null]));
    return createPageDraft(spec.template, createPageId(), {
      theme,
      slots: slotMap,
      section: spec.section,
    });
  });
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
