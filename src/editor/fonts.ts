import type { ProjectFonts } from './types';

export interface FontOption {
  id: string;
  label: string;
  /** Latin display name used in the English interface. */
  englishLabel: string;
  stack: string;
  /** True when the stack renders Chinese text with a CJK-first face. */
  chinese: boolean;
}

export const FONT_OPTIONS: FontOption[] = [
  {
    id: 'default',
    label: '默认',
    englishLabel: 'Default',
    stack: 'var(--font-display)',
    chinese: true,
  },
  {
    id: 'serif-cn',
    label: '思源宋体',
    englishLabel: 'Noto Serif SC',
    stack: '"FF Serif SC", "Noto Serif CJK SC", "Songti SC", SimSun, "Noto Sans CJK SC", serif',
    chinese: true,
  },
  {
    id: 'sans-cn',
    label: '思源黑体',
    englishLabel: 'Noto Sans SC',
    stack: '"FF Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "Noto Serif CJK SC", sans-serif',
    chinese: true,
  },
  {
    id: 'wenkai',
    label: '霞鹜文楷',
    englishLabel: 'LXGW WenKai',
    stack: '"LXGW WenKai Display", "Kaiti SC", "Noto Serif CJK SC", "Songti SC", serif',
    chinese: true,
  },
  {
    id: 'mashanzheng',
    label: '马善政毛笔楷书',
    englishLabel: 'Ma Shan Zheng',
    stack: '"FF Ma Shan Zheng", "Ma Shan Zheng", "Noto Serif CJK SC", "Songti SC", "Noto Sans CJK SC", cursive, serif',
    chinese: true,
  },
  {
    id: 'zhimangxing',
    label: '志莽行书',
    englishLabel: 'Zhi Mang Xing',
    stack: '"FF Zhi Mang Xing", "Zhi Mang Xing", "Noto Serif CJK SC", "Songti SC", "Noto Sans CJK SC", cursive, serif',
    chinese: true,
  },
  {
    id: 'longcang',
    label: '龙藏体',
    englishLabel: 'Long Cang',
    stack: '"FF Long Cang", "Long Cang", "Noto Serif CJK SC", "Songti SC", "Noto Sans CJK SC", cursive, serif',
    chinese: true,
  },
  {
    id: 'smileysans',
    label: '得意黑',
    englishLabel: 'Smiley Sans',
    stack: '"FF Smiley Sans", "Smiley Sans", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif',
    chinese: true,
  },
];

export const DEFAULT_PROJECT_FONTS: ProjectFonts = {
  title: 'default',
  deck: 'default',
  caption: 'default',
  body: 'default',
};

export const PROJECT_FONT_ROLES = ['title', 'deck', 'caption'] as const;

export function getFontOption(id: string | null | undefined) {
  return FONT_OPTIONS.find((font) => font.id === id) ?? FONT_OPTIONS[0];
}

const LEGACY_FONT_IDS: Record<string, string> = {
  'default-display': 'default',
  'default-ui': 'default',
  inherit: 'default',
  editorial: 'serif-cn',
  inter: 'sans-cn',
};

export function normalizeProjectFonts(fonts: Partial<ProjectFonts> | null | undefined): ProjectFonts {
  const pick = (value: string | undefined, fallback: string) => {
    const normalized = value && LEGACY_FONT_IDS[value] ? LEGACY_FONT_IDS[value] : value;
    return FONT_OPTIONS.some((font) => font.id === normalized) ? (normalized as string) : fallback;
  };
  return {
    title: pick(fonts?.title, DEFAULT_PROJECT_FONTS.title),
    deck: pick(fonts?.deck, DEFAULT_PROJECT_FONTS.deck),
    caption: pick(fonts?.caption, DEFAULT_PROJECT_FONTS.caption),
    body: pick(fonts?.body, DEFAULT_PROJECT_FONTS.body),
  };
}

/**
 * Warm the selected project fonts without blocking rendering. The browser
 * swaps the real face in when it arrives; the full CJK fallback stack keeps
 * every glyph visible in the meantime.
 */
export function preloadProjectFonts(fonts: Partial<ProjectFonts> | null | undefined) {
  if (typeof document === 'undefined' || !('fonts' in document)) {
    return;
  }
  const normalized = normalizeProjectFonts(fonts);
  const seen = new Set<string>();
  (['title', 'deck', 'caption', 'body'] as const).forEach((role) => {
    const id = normalized[role];
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    const family = getFontOption(id).stack.split(',')[0]?.trim();
    if (!family || family.startsWith('var(')) {
      return;
    }
    void document.fonts.load(`16px ${family}`).catch(() => {});
  });
}

/** CSS custom properties consumed by the magazine page styles. */
export function buildProjectFontVars(fonts: Partial<ProjectFonts> | null | undefined) {
  const normalized = normalizeProjectFonts(fonts);
  return {
    '--page-font-title': getFontOption(normalized.title).stack,
    '--page-font-deck': getFontOption(normalized.deck).stack,
    '--page-font-caption': getFontOption(normalized.caption).stack,
    '--page-font-body': getFontOption(normalized.body).stack,
  } as Record<string, string>;
}
