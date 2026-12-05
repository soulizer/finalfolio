import { translate } from '../i18n';
import {
  createPageDraft,
  getPageSlotOrder,
  templateMeta,
} from './demoData';
import {
  PROJECT_FRAME_RADIUS_DEFAULT,
  PROJECT_FRAME_RADIUS_MAX,
  PROJECT_FRAME_RADIUS_MIN,
  PROJECT_PAGE_LIMIT,
} from './limits';
import type { Asset, CropSettings, PageThemeId, ProjectFonts, ProjectState, TemplateId } from './types';
import { FONT_OPTIONS, normalizeProjectFonts } from './fonts';

export const AI_PAGE_TEMPLATES: TemplateId[] = [
  'cover',
  'essay',
  'folio',
  'bleed',
  'grid',
  'diptych',
  'contrast',
  'panorama',
  'mosaic',
  'triptych',
  'band',
  'plate',
  'stack',
  'feature',
  'contact',
  'strip',
  'quintet',
  'hexa',
];

export const AI_PAGE_THEMES: PageThemeId[] = [
  'warm-beige',
  'butter-cream',
  'pale-blue',
  'sea-glass',
  'pure-white',
  'light-gray',
  'sandstone',
  'sage-mist',
  'dusty-rose',
  'pearl-blush',
];

export type AiPlanPage = {
  template: TemplateId;
  theme: PageThemeId;
  kicker: string;
  title: string;
  deck: string;
  body: string;
  caption: string;
  assetIndexes: number[];
  /** Per-slot crop chosen by the plan. Missing slots use the default crop. */
  crops?: Record<string, CropSettings>;
  /** Raw model output shape; normalized into assetIndexes/crops above. */
  frames?: Array<{ slot?: string; assetIndex?: number | string; crop?: Partial<CropSettings> }>;
};

export type AiPlan = {
  id: string;
  name: string;
  style: string;
  summary: string;
  /** Optional per-plan folio identity; falls back to the bundle values. */
  folioTitle?: string;
  folioSubtitle?: string;
  issue?: string;
  frameRadius?: number;
  pageCount: number;
  photoCount: number;
  pages: AiPlanPage[];
};

export type AiPlanBundle = {
  folioTitle: string;
  folioSubtitle: string;
  issue: string;
  frameRadius: number;
  plans: AiPlan[];
  prompt: string;
  /** Optional typography chosen by the AI from the bundled font ids. */
  fonts?: Partial<ProjectFonts>;
  providerName?: string;
};

/** How many photo frames a built-in template has. */
export function planPageCapacity(template: TemplateId) {
  return getPageSlotOrder({ template, customTemplate: null }).length;
}

/**
 * Every page must carry a title: the server rejects projects with empty page
 * titles, and a blank heading is a broken page for the reader. Providers
 * sometimes omit the title, and the padding pages we add ourselves (odd page
 * count, unused photos) have no model copy at all — both get the localized
 * starter title for their template instead.
 */
const AI_FALLBACK_ROLE: Record<TemplateId, string> = {
  cover: 'AI opening',
  essay: 'AI feature',
  folio: 'AI feature',
  bleed: 'AI opening',
  grid: 'AI details',
  diptych: 'AI pairing',
  contrast: 'AI pairing',
  panorama: 'AI wide view',
  mosaic: 'AI details',
  triptych: 'AI sequence',
  band: 'AI sequence',
  plate: 'AI plate',
  overlay: 'AI overlay',
  poster: 'AI poster',
  cameo: 'AI cameo',
  stack: 'AI stack',
  feature: 'AI feature',
  contact: 'AI contact',
  strip: 'AI details',
  quintet: 'AI details',
  hexa: 'AI details',
  custom: 'AI details',
};

function defaultPlanPageTitle(template: TemplateId, page?: Partial<AiPlanPage>, baseTitle = '') {
  const kicker = sanitizeString(page?.kicker);
  if (kicker) {
    return kicker;
  }
  const caption = sanitizeString(page?.caption);
  if (caption) {
    return caption.length > 28 ? `${caption.slice(0, 27)}…` : caption;
  }
  const role = translate(AI_FALLBACK_ROLE[template] ?? 'Details');
  const base = sanitizeString(baseTitle);
  return base ? `${base} · ${role}` : role;
}

function createEmptyPlanPage(template: TemplateId, theme: PageThemeId, baseTitle = ''): AiPlanPage {
  return {
    template,
    theme,
    kicker: '',
    title: defaultPlanPageTitle(template, undefined, baseTitle),
    deck: '',
    body: '',
    caption: '',
    assetIndexes: [],
  };
}

/**
 * The model tends to leave some selected photos unused. Every selected photo
 * must land somewhere: fill free frames first, then append pages until every
 * photo is placed. The caller keeps the page count even afterwards.
 */
function ensureAllPhotosUsed(pages: AiPlanPage[], imageCount: number, baseTitle = ''): AiPlanPage[] {
  if (!Number.isFinite(imageCount) || imageCount <= 0) {
    return pages;
  }

  const used = new Set<number>();
  pages.forEach((page) => page.assetIndexes.forEach((index) => used.add(index)));
  const missing: number[] = [];
  for (let index = 0; index < imageCount; index += 1) {
    if (!used.has(index)) {
      missing.push(index);
    }
  }
  if (!missing.length) {
    return pages;
  }

  const result = pages.map((page) => ({ ...page, assetIndexes: [...page.assetIndexes] }));

  // Never inject photos into a page the model already wrote copy for: the
  // title/caption would then describe different images. Append dedicated
  // filler pages instead, largest capacity first.
  const fillers: Array<{ template: TemplateId; capacity: number }> = [
    { template: 'grid', capacity: 4 },
    { template: 'triptych', capacity: 3 },
    { template: 'diptych', capacity: 2 },
    { template: 'folio', capacity: 1 },
  ];
  while (missing.length && result.length < PROJECT_PAGE_LIMIT) {
    const remaining = missing.length;
    const filler = fillers.find((entry) => entry.capacity <= remaining) ?? fillers[fillers.length - 1];
    const template = remaining === 1 ? 'folio' : filler.template;
    const capacity = remaining === 1 ? 1 : filler.capacity;
    const theme = result[result.length - 1]?.theme ?? 'warm-beige';
    const page = createEmptyPlanPage(template, theme, baseTitle);
    page.assetIndexes = missing.splice(0, capacity);
    result.push(page);
  }

  return result;
}

function clampFrameRadius(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return PROJECT_FRAME_RADIUS_DEFAULT;
  }

  return Math.min(PROJECT_FRAME_RADIUS_MAX, Math.max(PROJECT_FRAME_RADIUS_MIN, Math.round(value)));
}

function sanitizeString(value: unknown, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function normalizeAiCrop(value: unknown): CropSettings {
  const crop = value && typeof value === 'object' ? (value as Partial<CropSettings>) : {};
  return {
    x: typeof crop.x === 'number' && Number.isFinite(crop.x) ? Math.min(100, Math.max(0, crop.x)) : 50,
    y: typeof crop.y === 'number' && Number.isFinite(crop.y) ? Math.min(100, Math.max(0, crop.y)) : 50,
    scale:
      typeof crop.scale === 'number' && Number.isFinite(crop.scale)
        ? Math.min(4, Math.max(1, crop.scale))
        : 1,
    fit: 'cover',
  };
}

function normalizePage(value: unknown, imageCount: number, baseTitle = ''): AiPlanPage | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const page = value as Partial<AiPlanPage>;
  const template = typeof page.template === 'string' ? page.template.toLowerCase() : '';
  if (!template || !AI_PAGE_TEMPLATES.includes(template as TemplateId)) {
    return null;
  }

  const rawTheme = typeof page.theme === 'string' ? page.theme.toLowerCase() : '';
  const theme = AI_PAGE_THEMES.includes(rawTheme as PageThemeId) ? (rawTheme as PageThemeId) : 'warm-beige';
  const slotOrder = getPageSlotOrder({ template: template as TemplateId, customTemplate: null });
  const frames = Array.isArray(page.frames) ? page.frames : null;

  let assetIndexes: number[] = [];
  let crops: Record<string, CropSettings> | undefined;

  if (frames?.length) {
    const bySlot = new Map<string, { assetIndex: number; crop: CropSettings }>();
    frames.forEach((frame) => {
      if (!frame || typeof frame !== 'object') {
        return;
      }
      const entry = frame as { slot?: unknown; assetIndex?: unknown; crop?: unknown };
      const slot = typeof entry.slot === 'string' ? entry.slot.trim() : '';
      if (!slotOrder.includes(slot) || bySlot.has(slot)) {
        return;
      }
      const assetIndex =
        typeof entry.assetIndex === 'number' && Number.isInteger(entry.assetIndex)
          ? entry.assetIndex
          : typeof entry.assetIndex === 'string' && /^\d+$/.test(entry.assetIndex)
            ? Number(entry.assetIndex)
            : -1;
      if (assetIndex < 0 || assetIndex >= imageCount) {
        return;
      }
      bySlot.set(slot, { assetIndex, crop: normalizeAiCrop(entry.crop) });
    });
    if (bySlot.size) {
      assetIndexes = slotOrder.map((slot) => bySlot.get(slot)?.assetIndex ?? -1);
      crops = Object.fromEntries(slotOrder.map((slot) => [slot, bySlot.get(slot)?.crop ?? normalizeAiCrop(null)]));
    }
  }

  if (!assetIndexes.length) {
    assetIndexes = Array.isArray(page.assetIndexes)
      ? page.assetIndexes
          .map((index) => {
            if (typeof index === 'number' && Number.isInteger(index)) {
              return index;
            }
            if (typeof index === 'string' && /^\d+$/.test(index)) {
              return Number(index);
            }
            return null;
          })
          .filter((index): index is number => index !== null && index >= 0 && index < imageCount)
          .slice(0, 8)
      : [];
  }

  return {
    template: template as TemplateId,
    theme,
    kicker: sanitizeString(page.kicker),
    title: sanitizeString(page.title) || defaultPlanPageTitle(template as TemplateId, page, baseTitle),
    deck: sanitizeString(page.deck),
    body: sanitizeString(page.body),
    caption: sanitizeString(page.caption),
    assetIndexes,
    ...(crops ? { crops } : {}),
  };
}

function normalizeAiFonts(value: unknown): Partial<ProjectFonts> | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const source = value as Partial<Record<keyof ProjectFonts, unknown>>;
  const next: Partial<ProjectFonts> = {};
  (['title', 'deck', 'caption', 'body'] as const).forEach((role) => {
    const id = source[role];
    if (typeof id === 'string' && FONT_OPTIONS.some((font) => font.id === id)) {
      next[role] = id;
    }
  });
  return Object.keys(next).length ? next : undefined;
}

export function normalizeAiPlanBundle(value: unknown, prompt: string, imageCount = Number.POSITIVE_INFINITY): AiPlanBundle {
  const payload = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const rawPlans = Array.isArray(payload.plans) ? payload.plans : [];
  const plans = rawPlans
    .map((rawPlan, planIndex) => {
      if (!rawPlan || typeof rawPlan !== 'object') {
        return null;
      }

      const plan = rawPlan as Record<string, unknown>;
      const planBaseTitle =
        sanitizeString(plan.folioTitle) || sanitizeString(payload.folioTitle) || sanitizeString(plan.name);
      const pages = (Array.isArray(plan.pages) ? plan.pages : [])
        .map((page) => normalizePage(page, imageCount, planBaseTitle))
        .filter((page): page is AiPlanPage => Boolean(page))
        .slice(0, PROJECT_PAGE_LIMIT);
      if (!pages.length) {
        return null;
      }

      // Turn.js reads more naturally with an even page count. The prompt asks
      // for an even count, and this fallback keeps the promise if a provider
      // returns an odd sequence.
      if (pages.length % 2 === 1 && pages.length < PROJECT_PAGE_LIMIT) {
        const lastPage = pages[pages.length - 1];
        const closingAssetIndex = [...lastPage.assetIndexes].reverse().find((index) => index >= 0 && index < imageCount);
        const closingPage = createEmptyPlanPage('folio', lastPage.theme, planBaseTitle);
        closingPage.assetIndexes = closingAssetIndex === undefined ? [] : [closingAssetIndex];
        pages.push(closingPage);
      }

      const filledPages = [...ensureAllPhotosUsed(pages, imageCount, planBaseTitle)];
      if (filledPages.length % 2 === 1 && filledPages.length < PROJECT_PAGE_LIMIT) {
        const lastPage = filledPages[filledPages.length - 1];
        filledPages.push(createEmptyPlanPage('folio', lastPage.theme, planBaseTitle));
      }

      const usedIndexes = new Set<number>();
      filledPages.forEach((page) =>
        page.assetIndexes.forEach((index) => {
          if (index >= 0) {
            usedIndexes.add(index);
          }
        }),
      );

      return {
        id: sanitizeString(plan.id, `plan-${planIndex + 1}`),
        name: sanitizeString(plan.name, `Plan ${planIndex + 1}`),
        style: sanitizeString(plan.style),
        summary: sanitizeString(plan.summary),
        ...(sanitizeString(plan.folioTitle) ? { folioTitle: sanitizeString(plan.folioTitle) } : {}),
        ...(sanitizeString(plan.folioSubtitle) ? { folioSubtitle: sanitizeString(plan.folioSubtitle) } : {}),
        ...(sanitizeString(plan.issue) ? { issue: sanitizeString(plan.issue) } : {}),
        ...(typeof plan.frameRadius === 'number' ? { frameRadius: clampFrameRadius(plan.frameRadius) } : {}),
        pageCount: filledPages.length,
        photoCount: usedIndexes.size,
        pages: filledPages,
      } satisfies AiPlan;
    })
    .filter((plan): plan is AiPlan => Boolean(plan))
    .slice(0, 3);

  if (!plans.length) {
    throw new Error('The AI response did not contain any usable plans.');
  }

  return {
    folioTitle: sanitizeString(payload.folioTitle),
    folioSubtitle: sanitizeString(payload.folioSubtitle),
    issue: sanitizeString(payload.issue),
    frameRadius: clampFrameRadius(payload.frameRadius),
    plans,
    prompt,
    ...(normalizeAiFonts(payload.fonts) ? { fonts: normalizeAiFonts(payload.fonts) } : {}),
    providerName: sanitizeString(payload.providerName) || undefined,
  };
}

export function applyAiPlanToProject({
  project,
  bundle,
  plan,
  assets,
  createPageId,
}: {
  project: ProjectState;
  bundle: AiPlanBundle;
  plan: AiPlan;
  assets: Array<Asset | null>;
  createPageId: () => string;
}): ProjectState {
  const pages = plan.pages.slice(0, PROJECT_PAGE_LIMIT).map((page) => {
    const slotOrder = getPageSlotOrder({ template: page.template, customTemplate: null });
    const slots = Object.fromEntries(
      slotOrder.map((slot, slotIndex) => {
        const assetIndex = page.assetIndexes[slotIndex];
        return [slot, typeof assetIndex === 'number' ? assets[assetIndex]?.id ?? null : null];
      }),
    );

    return createPageDraft(page.template, createPageId(), {
      theme: page.theme,
      kicker: page.kicker,
      title: page.title.trim() || defaultPlanPageTitle(page.template, page, plan.folioTitle || bundle.folioTitle),
      deck: page.deck,
      body: page.body,
      caption: page.caption,
      slots,
      ...(page.crops ? { crops: page.crops } : {}),
    });
  });

  return {
    ...project,
    // The chosen plan owns the folio identity: title, subtitle, issue mark and
    // frame radius all change together with the pages.
    title: plan.folioTitle || bundle.folioTitle || project.title,
    subtitle: plan.folioSubtitle || bundle.folioSubtitle || project.subtitle,
    issue: plan.issue || bundle.issue || project.issue,
    frameRadius: clampFrameRadius(plan.frameRadius ?? bundle.frameRadius),
    fonts: { ...normalizeProjectFonts(project.fonts), ...(bundle.fonts ?? {}) },
    pages: pages.length ? pages : project.pages,
  };
}

export function aiTemplateLabel(template: TemplateId) {
  return templateMeta[template]?.label ?? template;
}
