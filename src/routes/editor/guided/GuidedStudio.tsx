import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import type { Asset, PageData, PageThemeId, TemplateId } from '../../../editor/types';
import type { UnalbumPhoto } from '../../../editor/api';
import {
  generatePageCopy,
  type PageCopyField,
  type PageCopyRequestPage,
  type PageCopyResult,
} from '../../../editor/api';
import { getAssetSource, getAssetThumbFallback } from '../../../editor/assetResources';
import {
  getPageSlotOrder,
  getStarterCopy,
  getTemplateLabel,
  pageThemeMeta,
  pageThemeOrder,
  remapPageToTemplate,
} from '../../../editor/demoData';
import { assetCacheKey, readCachedProfile } from '../../../editor/aiCache';
import { enqueueAiPreAnalysis, ensureAiProfiles } from '../../../editor/aiPreAnalysis';
import {
  PAGE_BODY_LIMIT,
  PAGE_CAPTION_LIMIT,
  PAGE_DECK_LIMIT,
  PAGE_KICKER_LIMIT,
  PAGE_TITLE_LIMIT,
  PROJECT_FRAME_RADIUS_MAX,
  PROJECT_FRAME_RADIUS_MIN,
} from '../../../editor/limits';
import { LayoutThumbnail, pageFrameBoxes } from '../../../components/LayoutThumbnail';
import { MagazinePreview } from '../../../components/MagazinePreview';
import { parseUrlLines, type UrlImportResult } from '../../../editor/urlImport';
import { PhotoThumb } from '../../../ui/PhotoThumb';
import { MarqueeGrid } from '../../../ui/MarqueeGrid';
import { CloseIconButton } from '../../../ui/CloseIconButton';
import { useModalFocus } from '../../../ui/useModalFocus';
import { countLabel, useT } from '../../../i18n';
import {
  GUIDED_STEPS,
  arrangePhotosForTemplate,
  buildGuidedPages,
  copyFieldsForTemplate,
  openingTemplateFor,
  mergeGuidedCopyPages,
  planAutoArrangePages,
  planPagesForSizes,
  recommendTemplates,
  suggestCombinations,
  templateSlotCount,
  templatesForSlotCount,
  templatesForSwap,
  photoOrientation,
  rankTemplatesForPhotos,
  type AutoArrangePhoto,
  type GuidedPageSpec,
  type GuidedStep,
} from './guidedModel';

type GuidedStudioProps = {
  open: boolean;
  assets: Asset[];
  unalbumPhotos: Array<{ photo: UnalbumPhoto; asset: Asset }>;
  unalbumLoading: boolean;
  unalbumHasMore: boolean;
  onLoadMoreUnalbum: () => void | Promise<void>;
  onImportUnalbumPhoto: (photo: UnalbumPhoto) => Promise<Asset | null>;
  onUploadPhotos: (files: File[]) => Promise<Array<Asset | null> | null>;
  onImportUrls: (urls: string[]) => Promise<UrlImportResult>;
  projectTitle: string;
  projectSubtitle: string;
  issueMark: string;
  theme: PageThemeId;
  frameRadius: number;
  onFrameRadiusChange: (value: number) => void;
  signedIn: boolean;
  onRequestSignIn: () => void;
  failedUploadCount: number;
  onRetryFailedUploads: () => Promise<Array<Asset | null> | null | void>;
  storageKey?: string;
  createPageId: () => string;
  onApply: (pages: PageData[], usedAssets: Asset[]) => void;
  onClose: () => void;
  onUseTemplates: () => void;
};

const STEP_LABELS: Record<GuidedStep, string> = {
  photos: 'Photos & layout',
  copy: 'Copy & style',
};

const COPY_FIELDS: PageCopyField[] = ['kicker', 'title', 'deck', 'body', 'caption'];

const COPY_FIELD_LABELS: Record<PageCopyField, string> = {
  kicker: 'Kicker',
  title: 'Title',
  deck: 'Deck',
  body: 'Body',
  caption: 'Caption',
};

const COPY_FIELD_LIMITS: Record<PageCopyField, number> = {
  kicker: PAGE_KICKER_LIMIT,
  title: PAGE_TITLE_LIMIT,
  deck: PAGE_DECK_LIMIT,
  body: PAGE_BODY_LIMIT,
  caption: PAGE_CAPTION_LIMIT,
};

/**
 * A newly revealed inline panel scrolls itself into view so opening a picker
 * near the bottom of a scroll area never goes unnoticed.
 */
function InlinePicker({ children, className }: { children: ReactNode; className: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

function computeColorPopoverAnchor(rect: DOMRect) {
  const width = Math.min(188, window.innerWidth - 24);
  const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
  const estimatedHeight = 160;
  const top =
    rect.bottom + 6 + estimatedHeight > window.innerHeight
      ? Math.max(12, rect.top - estimatedHeight - 6)
      : rect.bottom + 6;
  return { left, top };
}

type GuidedDraftState = {
  version: 1;
  step: GuidedStep;
  selectedIds: string[];
  arrangedPages: GuidedPageSpec[];
  copyPages: PageData[] | null;
  copyStatus: Record<string, 'ai' | 'edited'>;
  pendingCopy: Record<string, Partial<Record<PageCopyField, string>>>;
  aiFilled: Record<string, PageCopyField[]>;
};

type GuidedHistoryState = {
  selectedIds: string[];
  arrangedPages: GuidedPageSpec[];
  copyPages: PageData[] | null;
  copyStatus: Record<string, 'ai' | 'edited'>;
  pendingCopy: Record<string, Partial<Record<PageCopyField, string>>>;
  aiFilled: Record<string, PageCopyField[]>;
};

/** True when this browser holds a guided-studio draft worth reopening. */
export function hasStoredGuidedDraft(storageKey: string): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const raw = window.localStorage.getItem(`finalfolio-guided-draft-v1:${storageKey}`);
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw) as Partial<GuidedDraftState>;
    return Boolean(
      (Array.isArray(parsed.selectedIds) && parsed.selectedIds.length) ||
        (Array.isArray(parsed.arrangedPages) && parsed.arrangedPages.length) ||
        (Array.isArray(parsed.copyPages) && parsed.copyPages.length),
    );
  } catch {
    return false;
  }
}

function readGuidedDraft(storageKey: string): GuidedDraftState | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(`finalfolio-guided-draft-v1:${storageKey}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<GuidedDraftState>;
    if (!parsed || parsed.version !== 1) {
      return null;
    }
    return {
      version: 1,
      step: parsed.step === 'copy' ? 'copy' : 'photos',
      selectedIds: Array.isArray(parsed.selectedIds) ? parsed.selectedIds.filter((id): id is string => typeof id === 'string') : [],
      arrangedPages: Array.isArray(parsed.arrangedPages)
        ? (parsed.arrangedPages as GuidedPageSpec[]).filter((page) => page && typeof page.id === 'string' && typeof page.template === 'string' && Array.isArray(page.assetIds))
        : [],
      copyPages: Array.isArray(parsed.copyPages) ? (parsed.copyPages as PageData[]) : null,
      copyStatus: parsed.copyStatus && typeof parsed.copyStatus === 'object' ? (parsed.copyStatus as Record<string, 'ai' | 'edited'>) : {},
      pendingCopy: parsed.pendingCopy && typeof parsed.pendingCopy === 'object' ? (parsed.pendingCopy as Record<string, Partial<Record<PageCopyField, string>>>) : {},
      aiFilled: parsed.aiFilled && typeof parsed.aiFilled === 'object' ? (parsed.aiFilled as Record<string, PageCopyField[]>) : {},
    };
  } catch {
    return null;
  }
}

/**
 * Row-major masonry: cards keep their natural height and read left-to-right,
 * top-to-bottom (a CSS column flow would read top-to-bottom first).
 */
function MasonryGrid({ children, className }: { children: ReactNode; className?: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return undefined;
    }
    const row = 1;
    const gap = 12;
    const layout = () => {
      const items = Array.from(container.children) as HTMLElement[];
      items.forEach((item) => {
        item.style.gridRowEnd = 'auto';
        const height = item.getBoundingClientRect().height;
        // Row-gap is 0 on the container (the card carries a bottom margin), so
        // a 1px row unit lands the card flush: the gutter is exactly `gap` in
        // both directions instead of rounding up to the next 8px row.
        const span = Math.max(1, Math.ceil((height + gap) / row));
        item.style.gridRowEnd = `span ${span}`;
      });
    };
    layout();
    const observer = new ResizeObserver(layout);
    Array.from(container.children).forEach((item) => observer.observe(item));
    window.addEventListener('resize', layout);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', layout);
    };
  }, [children]);

  return (
    <div ref={containerRef} className={['guided-masonry', className ?? ''].filter(Boolean).join(' ')}>
      {children}
    </div>
  );
}

type PhotoTileProps = {
  asset: Asset;
  selected: boolean;
  onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  used?: boolean;
};

function PhotoTile({ asset, selected, onToggle, disabled, used }: PhotoTileProps) {
  const t = useT();
  const orientation = photoOrientation(asset);
  return (
    <button
      type="button"
      className={`ai-library-item${selected ? ' is-selected' : ''}${used ? ' is-used' : ''}`}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
    >
      <PhotoThumb
        fill
        src={getAssetSource(asset, 'thumb')}
        fallbackSrc={getAssetThumbFallback(asset)}
        alt={asset.name}
        placeholder={asset.placeholder}
      />
      <span className="ai-library-item__name">{asset.name}</span>
      {used ? <span className="guided-used-badge">{t('Used')}</span> : null}
      {orientation ? (
        <span
          className={`guided-orientation guided-orientation--${orientation}`}
          title={orientation === 'landscape' ? t('Landscape') : orientation === 'portrait' ? t('Portrait') : t('Square')}
          aria-hidden="true"
        />
      ) : null}
      {selected ? (
        <span className="ai-library-item__check" aria-hidden="true">
          ✓
        </span>
      ) : null}
    </button>
  );
}

function ResultPhoto({ asset }: { asset: Asset | undefined }) {
  if (!asset) {
    return null;
  }

  const orientation = photoOrientation(asset);

  return (
    <span className="guided-result-photo" title={asset.name}>
      <img src={getAssetSource(asset, 'thumb')} alt="" loading="lazy" />
      {orientation ? (
        <span className={`guided-orientation guided-orientation--${orientation}`} aria-hidden="true" />
      ) : null}
    </span>
  );
}

function makePageId() {
  return `guided-${Math.random().toString(36).slice(2, 10)}`;
}

export function GuidedStudio({
  open,
  assets,
  unalbumPhotos,
  unalbumLoading,
  unalbumHasMore,
  onLoadMoreUnalbum,
  onImportUnalbumPhoto,
  onUploadPhotos,
  onImportUrls,
  projectTitle,
  projectSubtitle,
  issueMark,
  theme,
  frameRadius,
  onFrameRadiusChange,
  signedIn,
  onRequestSignIn,
  failedUploadCount,
  onRetryFailedUploads,
  storageKey = 'new',
  createPageId,
  onApply,
  onClose,
  onUseTemplates,
}: GuidedStudioProps) {
  const t = useT();
  const [fileDropActive, setFileDropActive] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const photoDialogRef = useRef<HTMLDivElement | null>(null);
  const previewDialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(previewDialogRef, { active: previewOpen });
  const restoredRef = useRef<GuidedDraftState | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    restoredRef.current = readGuidedDraft(storageKey);
  }
  const restored = restoredRef.current;

  const [step, setStep] = useState<GuidedStep>(restored?.step ?? 'photos');
  const [selectedIds, setSelectedIds] = useState<string[]>(restored?.selectedIds ?? []);
  const [arrangedPages, setArrangedPages] = useState<GuidedPageSpec[]>(restored?.arrangedPages ?? []);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingPhotosId, setEditingPhotosId] = useState<string | null>(null);
  const [draggedPageId, setDraggedPageId] = useState<string | null>(null);
  const [photoDraft, setPhotoDraft] = useState<string[]>([]);
  const [photoOrientationFilter, setPhotoOrientationFilter] = useState<'all' | 'landscape' | 'portrait' | 'square'>('all');
  const [copyPages, setCopyPages] = useState<PageData[] | null>(restored?.copyPages ?? null);
  const [copyStatus, setCopyStatus] = useState<Record<string, 'ai' | 'edited'>>(restored?.copyStatus ?? {});
  const [pendingCopy, setPendingCopy] = useState<Record<string, Partial<Record<PageCopyField, string>>>>(
    restored?.pendingCopy ?? {},
  );
  const [aiFilled, setAiFilled] = useState<Record<string, PageCopyField[]>>(restored?.aiFilled ?? {});
  const [usedOpen, setUsedOpen] = useState(false);
  const [copyColorPageId, setCopyColorPageId] = useState<string | null>(null);
  const [copyColorAnchor, setCopyColorAnchor] = useState<{ left: number; top: number } | null>(null);
  const copyColorButtonRef = useRef<HTMLElement | null>(null);
  const [copyEditingTemplateId, setCopyEditingTemplateId] = useState<string | null>(null);
  const [copyEditingPhotosId, setCopyEditingPhotosId] = useState<string | null>(null);
  useModalFocus(photoDialogRef, { active: Boolean(editingPhotosId || copyEditingPhotosId) });
  const [copyPhotoDraft, setCopyPhotoDraft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyTargetCount, setCopyTargetCount] = useState(0);
  const copyAbortRef = useRef<AbortController | null>(null);
  const copyPagesRef = useRef<PageData[] | null>(copyPages);
  copyPagesRef.current = copyPages;
  const copyStatusRef = useRef(copyStatus);
  copyStatusRef.current = copyStatus;
  const pendingCopyRef = useRef(pendingCopy);
  pendingCopyRef.current = pendingCopy;
  const aiFilledRef = useRef(aiFilled);
  aiFilledRef.current = aiFilled;
  const copySnapshotRef = useRef<Map<string, Record<PageCopyField, string>> | null>(null);
  const finishedRef = useRef(false);
  const pendingMatchRef = useRef<{ kind: 'template'; template: TemplateId } | { kind: 'sizes'; sizes: number[] } | null>(null);
  const previousUsedCountRef = useRef(0);
  const [copyElapsed, setCopyElapsed] = useState(0);
  const [analysisProgress, setAnalysisProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(() =>
    restored && (restored.arrangedPages.length > 0 || (restored.copyPages?.length ?? 0) > 0)
      ? t('Restored your saved draft.')
      : null,
  );
  const [importingIds, setImportingIds] = useState<Set<string>>(new Set());
  const [remoteSelected, setRemoteSelected] = useState<Set<string>>(new Set());
  const remoteSelectedRef = useRef(remoteSelected);
  remoteSelectedRef.current = remoteSelected;
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState('');
  // Photos created inside the studio that the editor's library merge may not
  // have picked up yet. They render and apply immediately either way.
  const [extraAssets, setExtraAssets] = useState<Asset[]>([]);

  const historyRef = useRef<{
    past: GuidedHistoryState[];
    future: GuidedHistoryState[];
    current: GuidedHistoryState;
    lastChangeAt: number;
    lastChangeKind: 'text' | 'structural';
  } | null>(null);
  if (!historyRef.current) {
    historyRef.current = {
      past: [],
      future: [],
      current: { selectedIds, arrangedPages, copyPages, copyStatus, pendingCopy, aiFilled },
      lastChangeAt: 0,
      lastChangeKind: 'structural',
    };
  }
  const applyingHistoryRef = useRef(false);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });

  // Record every studio edit into an undo stack. Consecutive copy-field edits
  // are coalesced into one typing burst so one Ctrl+Z restores the text from
  // before the burst instead of one keystroke.
  useEffect(() => {
    if (applyingHistoryRef.current) {
      applyingHistoryRef.current = false;
      return;
    }
    const history = historyRef.current;
    if (!history) {
      return;
    }
    const next: GuidedHistoryState = { selectedIds, arrangedPages, copyPages, copyStatus, pendingCopy, aiFilled };
    const coreOf = (snapshot: GuidedHistoryState) =>
      JSON.stringify({
        selectedIds: snapshot.selectedIds,
        arrangedPages: snapshot.arrangedPages,
        copyStatus: snapshot.copyStatus,
        pendingCopy: snapshot.pendingCopy,
        aiFilled: snapshot.aiFilled,
      });
    const sameCore = coreOf(history.current) === coreOf(next);
    const sameCopy = JSON.stringify(history.current.copyPages) === JSON.stringify(next.copyPages);
    if (sameCore && sameCopy) {
      return;
    }
    const now = Date.now();
    const textOnly = sameCore;
    const coalesce = textOnly && history.lastChangeKind === 'text' && now - history.lastChangeAt < 900;
    if (!coalesce) {
      history.past.push(history.current);
      if (history.past.length > 80) {
        history.past.shift();
      }
    }
    history.current = next;
    history.future = [];
    history.lastChangeAt = now;
    history.lastChangeKind = textOnly ? 'text' : 'structural';
    setHistoryState({ canUndo: history.past.length > 0, canRedo: false });
  }, [selectedIds, arrangedPages, copyPages, copyStatus, pendingCopy, aiFilled]);

  // Every edit is saved locally as it happens, so a refresh or an accidental
  // navigation never loses the studio's work.
  useEffect(() => {
    if (finishedRef.current || typeof window === 'undefined') {
      return;
    }
    if (step === 'photos' && !selectedIds.length && !arrangedPages.length && !copyPages?.length) {
      return;
    }
    try {
      const draft: GuidedDraftState = {
        version: 1,
        step,
        selectedIds,
        arrangedPages,
        copyPages,
        copyStatus,
        pendingCopy,
        aiFilled,
      };
      window.localStorage.setItem(`finalfolio-guided-draft-v1:${storageKey}`, JSON.stringify(draft));
    } catch {
      // Private mode or quota: the in-memory draft still works.
    }
  }, [aiFilled, arrangedPages, copyPages, copyStatus, pendingCopy, selectedIds, step, storageKey]);

  useEffect(() => {
    if (open) {
      finishedRef.current = false;
    }
  }, [open]);

  // Auto-collapse the used-photo tray whenever another photo gets placed.
  useEffect(() => {
    if (arrangedPages.length && previousUsedCountRef.current !== undefined) {
      const usedNow = new Set<string>();
      arrangedPages.forEach((page) => page.assetIds.forEach((id) => usedNow.add(id)));
      if (usedNow.size > previousUsedCountRef.current) {
        setUsedOpen(false);
      }
      previousUsedCountRef.current = usedNow.size;
    }
  }, [arrangedPages]);

  useEffect(() => {
    if (!copyBusy) {
      setCopyElapsed(0);
      return undefined;
    }
    const startedAt = Date.now();
    setCopyElapsed(0);
    const timer = window.setInterval(() => {
      setCopyElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [copyBusy]);

  const assetsById = useMemo(() => {
    const map = new Map<string, Asset>();
    [...assets, ...extraAssets].forEach((asset) => {
      if (!map.has(asset.id)) {
        map.set(asset.id, asset);
      }
    });
    return map;
  }, [assets, extraAssets]);

  const mergedAssets = useMemo(() => Array.from(assetsById.values()), [assetsById]);

  // Analysis belongs to the photo, not to the copy step: as soon as a photo is
  // selected (or placed) it goes into the background queue, and the profile is
  // stored in IndexedDB keyed by the asset. The copy step then sends words.
  useEffect(() => {
    if (!signedIn) {
      return;
    }
    const staged = selectedIds
      .map((id) => assetsById.get(id))
      .filter((asset): asset is Asset => Boolean(asset));
    const placed = arrangedPages
      .flatMap((page) => page.assetIds)
      .map((id) => assetsById.get(id))
      .filter((asset): asset is Asset => Boolean(asset));
    if (staged.length || placed.length) {
      enqueueAiPreAnalysis([...staged, ...placed]);
    }
  }, [selectedIds, arrangedPages, assetsById, signedIn]);

  const poolItems = useMemo(
    () => [
      ...mergedAssets.map((asset) => ({ key: `asset:${asset.id}`, asset, photo: null as UnalbumPhoto | null })),
      ...unalbumPhotos.map(({ photo, asset }) => ({ key: `unalbum:${photo.id}`, asset, photo })),
    ],
    [mergedAssets, unalbumPhotos],
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const matchesOrientationFilter = useCallback(
    (asset: Asset) =>
      photoOrientationFilter === 'all' || photoOrientation(asset) === photoOrientationFilter,
    [photoOrientationFilter],
  );
  const filteredPoolItems = useMemo(
    () => poolItems.filter((item) => matchesOrientationFilter(item.asset)),
    [matchesOrientationFilter, poolItems],
  );

  const usedIds = useMemo(() => {
    const used = new Set<string>();
    arrangedPages.forEach((page) => page.assetIds.forEach((id) => used.add(id)));
    return used;
  }, [arrangedPages]);

  const unusedPoolItems = useMemo(
    () => filteredPoolItems.filter((item) => !usedIds.has(item.asset.id)),
    [filteredPoolItems, usedIds],
  );
  const usedPoolItems = useMemo(
    () => filteredPoolItems.filter((item) => usedIds.has(item.asset.id)),
    [filteredPoolItems, usedIds],
  );

  // Selected photos are staged for the next layout. Used photos move into a
  // collapsed tray and stay selectable there for reuse.
  const unplacedIds = useMemo(
    () => Array.from(assetsById.keys()).filter((id) => !usedIds.has(id)),
    [assetsById, usedIds],
  );
  // An UnAlbum photo that is still copying is already a selection: it counts
  // towards the chosen photo total and drives which layouts are recommended.
  const pendingSelectedAssets = useMemo(() => {
    const list: Asset[] = [];
    remoteSelected.forEach((photoId) => {
      const item = poolItems.find((entry) => entry.photo?.id === photoId);
      if (item) {
        list.push(item.asset);
      }
    });
    return list;
  }, [poolItems, remoteSelected]);
  const pickedCount = selectedIds.length + pendingSelectedAssets.length;
  const pickedOrientations = useMemo(
    () => [
      ...selectedIds.map((id) => photoOrientation(assetsById.get(id))),
      ...pendingSelectedAssets.map((asset) => photoOrientation(asset)),
    ],
    [assetsById, pendingSelectedAssets, selectedIds],
  );
  const recommendationSignature = pickedOrientations.map((value) => value ?? '-').join(',');
  const recommendations = useMemo(() => {
    const ranked = rankTemplatesForPhotos(recommendTemplates(pickedCount), pickedOrientations);
    if (!pickedCount || arrangedPages.length) {
      return ranked;
    }
    // The first page is the cover, so a new sequence starts with the opening
    // layout for that photo count (a full cover for one, a panorama for two).
    const opening = openingTemplateFor(pickedCount);
    return opening ? [opening, ...ranked.filter((template) => template !== opening)] : ranked;
  }, [pickedCount, recommendationSignature, arrangedPages.length]);
  const combinations = useMemo(() => (pickedCount > 4 ? suggestCombinations(pickedCount) : []), [pickedCount]);
  const combinationPreviews = useMemo(
    () =>
      combinations.map((sizes) => ({
        sizes,
        pages: planPagesForSizes(sizes, photosWithOrientation(selectedIds)),
      })),
    [combinations, selectedIds, assetsById],
  );
  // Any field that still carries the template's sample text can be wiped in
  // one go (without turning its status into "Edited").
  const hasSampleCopy = useMemo(
    () =>
      (copyPages ?? []).some((page) => {
        const starter = getStarterCopy(page.template);
        return COPY_FIELDS.some((field) => {
          const value = (page[field] ?? '').trim();
          return Boolean(value) && value === (starter[field] ?? '').trim();
        });
      }),
    [copyPages],
  );

  const assetsRecord = useMemo(() => Object.fromEntries(assetsById), [assetsById]);

  // There is no separate cover: the first arranged page is the cover, exactly
  // as it will appear in the exported folio.
  const plan = arrangedPages;
  const previewPages = useMemo(() => {
    if (!previewOpen) {
      return [];
    }
    if (step === 'copy' && copyPages) {
      return copyPages;
    }
    if (!copyPages?.length) {
      return buildGuidedPages(plan, { createPageId, theme });
    }
    return mergeGuidedCopyPages(copyPages, plan, { createPageId, theme });
  }, [previewOpen, step, copyPages, plan, createPageId, theme]);

  const pageCount = arrangedPages.length;
  const usedCount = usedIds.size;
  const pendingImports = importingIds.size;

  const stepIndex = GUIDED_STEPS.indexOf(step);
  const canGoBack = stepIndex > 0;
  const canContinue = step === 'photos' ? pageCount > 0 : Boolean(copyPages?.length);

  const rememberAssets = useCallback((incoming: Asset[]) => {
    if (!incoming.length) {
      return;
    }
    setExtraAssets((current) => {
      const known = new Set(current.map((asset) => asset.id));
      const next = [...current];
      incoming.forEach((asset) => {
        if (!known.has(asset.id)) {
          known.add(asset.id);
          next.push(asset);
        }
      });
      return next;
    });
  }, []);

  const resetRemoteSelection = useCallback((photoId: string) => {
    setRemoteSelected((current) => {
      if (!current.has(photoId)) {
        return current;
      }
      const next = new Set(current);
      next.delete(photoId);
      remoteSelectedRef.current = next;
      return next;
    });
  }, []);

  const importRemote = useCallback(
    async (photo: UnalbumPhoto) => {
      if (importingIds.has(photo.id)) {
        return;
      }
      setError(null);
      setRemoteSelected((current) => {
        const next = new Set(current).add(photo.id);
        remoteSelectedRef.current = next;
        return next;
      });
      setImportingIds((current) => new Set(current).add(photo.id));
      try {
        const imported = await onImportUnalbumPhoto(photo);
        if (!imported) {
          setError(t('Unable to import this photo from UnAlbum.'));
          return;
        }
        rememberAssets([imported]);
        // If the user cleared the selection while the copy was running, the
        // imported photo must not silently re-select itself.
        if (remoteSelectedRef.current.has(photo.id)) {
          setSelectedIds((current) => (current.includes(imported.id) ? current : [...current, imported.id]));
        }
      } catch (importFailure) {
        setError(
          importFailure instanceof Error ? importFailure.message : t('Unable to import this photo from UnAlbum.'),
        );
      } finally {
        resetRemoteSelection(photo.id);
        setImportingIds((current) => {
          const next = new Set(current);
          next.delete(photo.id);
          return next;
        });
      }
    },
    [importingIds, onImportUnalbumPhoto, rememberAssets, resetRemoteSelection, t],
  );

  const togglePoolItem = useCallback(
    (item: (typeof poolItems)[number]) => {
      if (item.photo) {
        if (remoteSelected.has(item.photo.id)) {
          resetRemoteSelection(item.photo.id);
          return;
        }
        void importRemote(item.photo);
        return;
      }
      setError(null);
      // Deselecting a photo removes it from the staging set only. It must not
      // silently delete the photo from an arranged page.
      setSelectedIds((current) =>
        current.includes(item.asset.id)
          ? current.filter((id) => id !== item.asset.id)
          : [...current, item.asset.id],
      );
    },
    [importRemote, poolItems, remoteSelected, resetRemoteSelection, selectedSet],
  );

  const handleUpload = useCallback(
    async (files: File[]) => {
      if (!files.length) {
        return;
      }
      setError(null);
      setBusy(true);
      try {
        const uploaded = (await onUploadPhotos(files))?.filter((asset): asset is Asset => Boolean(asset)) ?? [];
        if (uploaded.length) {
          rememberAssets(uploaded);
          setSelectedIds((current) => {
            const next = [...current];
            uploaded.forEach((asset) => {
              if (!next.includes(asset.id)) {
                next.push(asset.id);
              }
            });
            return next;
          });
        }
      } catch (uploadFailure) {
        setError(uploadFailure instanceof Error ? uploadFailure.message : t('Unable to upload these photos.'));
      } finally {
        setBusy(false);
      }
    },
    [onUploadPhotos, rememberAssets, t],
  );

  const handleRetryFailedUploads = useCallback(async () => {
    if (busy) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const retried = (await onRetryFailedUploads())?.filter((asset): asset is Asset => Boolean(asset)) ?? [];
      if (retried.length) {
        rememberAssets(retried);
        setSelectedIds((current) => {
          const next = [...current];
          retried.forEach((asset) => {
            if (!next.includes(asset.id)) {
              next.push(asset.id);
            }
          });
          return next;
        });
      }
    } catch (retryFailure) {
      setError(retryFailure instanceof Error ? retryFailure.message : t('Unable to upload these photos.'));
    } finally {
      setBusy(false);
    }
  }, [busy, onRetryFailedUploads, rememberAssets, t]);

  const handleUrlImport = useCallback(async () => {
    const urls = parseUrlLines(urlValue);
    if (!urls.length || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await onImportUrls(urls);
      if (result.assets.length) {
        rememberAssets(result.assets);
        setSelectedIds((current) => {
          const next = [...current];
          result.assets.forEach((asset) => {
            if (!next.includes(asset.id)) {
              next.push(asset.id);
            }
          });
          return next;
        });
      }
      if (result.failedUrls.length) {
        setUrlValue(result.failedUrls.join('\n'));
        setError(
          t('%s URLs could not be imported.').replace('%s', String(result.failedUrls.length)),
        );
        return;
      }
      setUrlValue('');
      setUrlOpen(false);
    } catch (importFailure) {
      setError(importFailure instanceof Error ? importFailure.message : t('Unable to import these URLs.'));
    } finally {
      setBusy(false);
    }
  }, [busy, onImportUrls, rememberAssets, t, urlValue]);

  function photosWithOrientation(ids: string[]): AutoArrangePhoto[] {
    return ids.map((id) => ({ id, orientation: photoOrientation(assetsById.get(id)) }));
  }

  function applyMatchTemplate(template: TemplateId) {
    const arranged = arrangePhotosForTemplate(template, photosWithOrientation(selectedIds));
    const photos = arranged.assetIds;
    if (!photos.length) {
      return;
    }
    setArrangedPages((current) => [...current, { id: makePageId(), template, assetIds: photos }]);
    setSelectedIds((current) => current.filter((id) => !photos.includes(id)));
    setError(null);
  }

  function applyMatchSizes(sizes: number[]) {
    if (!selectedIds.length) {
      return;
    }
    const pages = planPagesForSizes(sizes, photosWithOrientation(selectedIds));
    if (!pages.length) {
      return;
    }
    setArrangedPages((current) => [
      ...current,
      ...pages.map((page) => ({ ...page, id: makePageId() })),
    ]);
    setSelectedIds([]);
    setError(null);
  }

  function matchTemplate(template: TemplateId) {
    if (!pickedCount) {
      return;
    }
    // A selected UnAlbum photo is still copying. Keep the intent and finish the
    // page as soon as its photo joins the library — never drop the click and
    // never make the user wait with a disabled layout.
    if (importingIds.size > 0 || remoteSelected.size > 0) {
      pendingMatchRef.current = { kind: 'template', template };
      setNotice(t('Adding your selected photos as soon as they finish importing.'));
      return;
    }
    applyMatchTemplate(template);
  }

  function matchSizes(sizes: number[]) {
    if (!pickedCount) {
      return;
    }
    if (importingIds.size > 0 || remoteSelected.size > 0) {
      pendingMatchRef.current = { kind: 'sizes', sizes };
      setNotice(t('Adding your selected photos as soon as they finish importing.'));
      return;
    }
    applyMatchSizes(sizes);
  }

  function removeArrangedPage(pageId: string) {
    setArrangedPages((current) => current.filter((page) => page.id !== pageId));
    setEditingTemplateId((current) => (current === pageId ? null : current));
    setEditingPhotosId((current) => (current === pageId ? null : current));
  }

  async function autoArrange() {
    if (!unplacedIds.length) {
      setNotice(t('Every photo is already placed.'));
      return;
    }
    const arrangedPhotos = await Promise.all(
        unplacedIds.map(async (id) => {
          const asset = assetsById.get(id);
          if (!asset) {
            return null;
          }
          let tags = asset.analysis?.tags ?? [];
          let description = asset.analysis?.description ?? '';
          if (!tags.length && !description) {
            try {
              const profile = await readCachedProfile(assetCacheKey(asset));
              if (profile) {
                tags = profile.tags ?? [];
                description = profile.description ?? '';
              }
            } catch {
              // An unreadable cache simply means this photo is placed by shape.
            }
          }
          return {
            id,
            orientation: photoOrientation(asset),
            tags,
            description,
            aspect: asset.width && asset.height ? asset.width / asset.height : undefined,
          };
        }),
    );
    const photos: AutoArrangePhoto[] = arrangedPhotos.filter(
      (photo): photo is NonNullable<typeof photo> => Boolean(photo),
    );

    const pages = planAutoArrangePages(photos, {
      hasExistingPages: arrangedPages.length > 0,
      lastTemplate: arrangedPages[arrangedPages.length - 1]?.template ?? null,
    });
    if (!pages.length) {
      return;
    }
    setArrangedPages((current) => [
      ...current,
      ...pages.map((page) => ({ ...page, id: makePageId() })),
    ]);
    setSelectedIds([]);
    setError(null);
    setNotice(
      t('Arranged %s photos across %s pages.')
        .replace('%s', String(unplacedIds.length))
        .replace('%s', String(pages.length)),
    );
  }

  // Finish a layout the user picked while an UnAlbum copy was still in flight.
  useEffect(() => {
    if (!pendingMatchRef.current || importingIds.size > 0 || remoteSelected.size > 0) {
      return;
    }
    const intent = pendingMatchRef.current;
    pendingMatchRef.current = null;
    if (intent.kind === 'template') {
      applyMatchTemplate(intent.template);
    } else {
      applyMatchSizes(intent.sizes);
    }
  }, [importingIds, remoteSelected, selectedIds]);

  /** Drop reorders the shelf: the dragged page lands before/after the target. */
  /**
   * Drag reordering is a live sort, not a line between cards: as the pointer
   * crosses another card's midpoint the pages reorder immediately, so the gap
   * that opens *is* the drop position. Releasing keeps that order.
   */
  function handlePageDragOver(event: React.DragEvent<HTMLElement>, pageId: string) {
    // The data transfer is the source of truth: a synthetic or very fast drag
    // can deliver `dragover` before React commits the `dragstart` state.
    const sourceId = draggedPageId || event.dataTransfer.getData('text/plain');
    if (!sourceId || sourceId === pageId) {
      return;
    }
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    setArrangedPages((current) => {
      const from = current.findIndex((page) => page.id === sourceId);
      const target = current.findIndex((page) => page.id === pageId);
      if (from < 0 || target < 0) {
        return current;
      }
      let insert = after ? target + 1 : target;
      if (from < insert) {
        insert -= 1;
      }
      if (insert === from) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(insert, 0, moved);
      return next;
    });
  }

  /** Reading order is export order, so a page can be nudged up or down. */
  function moveArrangedPage(pageId: string, delta: -1 | 1) {
    setArrangedPages((current) => {
      const index = current.findIndex((page) => page.id === pageId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.length) {
        return current;
      }
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  /** Everything on the shelf edits one page at a time. */
  function renameArrangedPage(pageId: string, next: string) {
    const value = next.trim() || undefined;
    setArrangedPages((current) =>
      current.map((page) => (page.id === pageId ? { ...page, section: value } : page)),
    );
  }

  function applyTemplateToPage(pageId: string, template: TemplateId) {
    const nextSlotCount = templateSlotCount(template);
    setArrangedPages((current) =>
      current.map((page) =>
        page.id === pageId
          ? { ...page, template, assetIds: page.assetIds.slice(0, nextSlotCount) }
          : page,
      ),
    );
    setEditingTemplateId(null);
  }

  function toggleDraftPhoto(assetId: string, limit: number) {
    setPhotoDraft((current) => {
      if (current.includes(assetId)) {
        return current.filter((id) => id !== assetId);
      }
      if (current.length >= limit) {
        return [...current.slice(1), assetId];
      }
      return [...current, assetId];
    });
  }

  function applyPhotosToPage(pageId: string) {
    const slotCount = templateSlotCount(arrangedPages.find((page) => page.id === pageId)?.template ?? 'cover');
    if (!photoDraft.length || photoDraft.length !== slotCount) {
      return;
    }
    setArrangedPages((current) =>
      current.map((page) => (page.id === pageId ? { ...page, assetIds: photoDraft } : page)),
    );
    setEditingPhotosId(null);
    setPhotoDraft([]);
  }

  function updateCopy(pageId: string, field: PageCopyField, value: string) {
    setCopyStatus((current) => {
      const next = { ...current, [pageId]: 'edited' as const };
      copyStatusRef.current = next;
      return next;
    });
    setCopyPages((current) => {
      const next = (current ?? []).map((page) =>
        page.id === pageId ? { ...page, [field]: value.slice(0, COPY_FIELD_LIMITS[field]) } : page,
      );
      copyPagesRef.current = next;
      return next;
    });
    // A manual edit removes the AI glow from that field: it is now the user's
    // own wording, not something the model wrote.
    setAiFilled((current) => {
      const fields = current[pageId];
      if (!fields?.includes(field)) {
        return current;
      }
      const remaining = fields.filter((entry) => entry !== field);
      const next = { ...current };
      if (remaining.length) {
        next[pageId] = remaining;
      } else {
        delete next[pageId];
      }
      aiFilledRef.current = next;
      return next;
    });
  }

  /**
   * The copy model receives words, never pixels: the description written when
   * the photo was selected (aiPreAnalysis, stored in IndexedDB keyed by the
   * asset) plus the tags that came with an UnAlbum import. That is why the copy
   * step is fast and why one analysis per photo is enough.
   */
  async function buildPhotoContext(asset: Asset) {
    const profile = await readCachedProfile(assetCacheKey(asset));
    const description = (asset.analysis?.description ?? '').trim() || profile?.description?.trim() || '';
    const tags = asset.analysis?.tags?.length ? asset.analysis.tags : (profile?.tags ?? []);
    return { name: asset.name, description, tags };
  }

  /** Filled frames of a page in the template's canonical slot order. */
  function pagePhotoSlots(page: PageData): Array<{ slot: string; id: string }> {
    return getPageSlotOrder(page)
      .map((slot) => ({ slot, id: page.slots[slot] }))
      .filter((entry): entry is { slot: string; id: string } => typeof entry.id === 'string' && Boolean(entry.id));
  }

  async function buildCopyRequest(target: PageData[]): Promise<PageCopyRequestPage[]> {
    return Promise.all(
      target.map(async (page) => {
        const fields = copyFieldsForTemplate(page.template);
        const placed = pagePhotoSlots(page);
        const photos = (
          await Promise.all(
            placed.map(async ({ slot, id }) => {
              const asset = assetsById.get(id);
              if (!asset) {
                return null;
              }
              const context = await buildPhotoContext(asset);
              return { ...context, slot };
            }),
          )
        ).filter((photo): photo is NonNullable<typeof photo> => Boolean(photo));

        return {
          // The starter page title is layout advice ("Use a two-image page"),
          // never content, so it must not reach the model.
          label: '',
          template: page.template,
          templateLabel: getTemplateLabel(page.template, page.customTemplate),
          slotCount: Math.max(1, placed.length),
          fields,
          // Real image-box sizes in millimetres, so the model knows how much
          // photo and how much room each page actually gives it.
          frames: pageFrameBoxes(page.template, page.customTemplate),
          photos,
        };
      }),
    );
  }

  async function writeCopy(targetIds?: string[]) {
    if (copyBusy) {
      return;
    }
    if (!signedIn) {
      onRequestSignIn();
      return;
    }
    const source = copyPagesRef.current ?? copyPages ?? [];
    const target = targetIds ? source.filter((page) => targetIds.includes(page.id)) : source;
    if (!target.length) {
      return;
    }
    // Remember what each field held when the request started: anything the user
    // changes while the model writes stays theirs.
    const snapshot = new Map<string, Record<PageCopyField, string>>();
    target.forEach((page) => {
      snapshot.set(page.id, {
        kicker: page.kicker ?? '',
        title: page.title ?? '',
        deck: page.deck ?? '',
        body: page.body ?? '',
        caption: page.caption ?? '',
      });
    });
    copySnapshotRef.current = snapshot;
    setCopyBusy(true);
    setCopyTargetCount(target.length);
    setError(null);
    const controller = new AbortController();
    copyAbortRef.current = controller;
    try {
      // One analysis per photo, done when it was selected; this waits for any
      // photo the background queue has not reached yet. The copy request that
      // follows contains no image data at all.
      const photoAssets = new Map<string, Asset>();
      target.forEach((page) =>
        Object.values(page.slots).forEach((id) => {
          if (typeof id !== 'string') {
            return;
          }
          const asset = assetsById.get(id);
          if (asset) {
            photoAssets.set(asset.id, asset);
          }
        }),
      );
      let undescribed = 0;
      if (photoAssets.size) {
        setAnalysisProgress({ done: 0, total: photoAssets.size });
        const analysis = await ensureAiProfiles(Array.from(photoAssets.values()), {
          signal: controller.signal,
          onProgress: (done, total) => setAnalysisProgress({ done, total }),
        });
        undescribed = Math.max(0, analysis.total - analysis.ready);
      }
      setAnalysisProgress(null);
      if (undescribed) {
        setNotice(
          t('%s photos have no description yet; copy will stay more general.').replace(
            '%s',
            String(undescribed),
          ),
        );
      }
      // Placeholder copy describes the editing workflow, not the folio.
      const briefParts = [
        projectTitle.trim() === t('Untitled Project') ? '' : projectTitle.trim(),
        projectSubtitle.trim() ===
        t('Upload photographs, shape the sequence page by page, then print only the finished magazine pages.')
          ? ''
          : projectSubtitle.trim(),
      ].filter(Boolean);
      const result = await generatePageCopy(briefParts.join(' · '), await buildCopyRequest(target), controller.signal);
      const updated = applyCopyResult(result.pages, target, source, snapshot);
      setNotice(t('Copy generated for %s pages.').replace('%s', String(target.length)));
      if (finishedRef.current) {
        // The user finished while the model was still writing; carry the copy
        // into the editor as soon as it lands.
        onApply(updated, usedAssetsForPages(updated));
      }
    } catch (copyFailure) {
      if (controller.signal.aborted) {
        // Cancelling is a choice, not a failure: the fields keep whatever they
        // had and the panel says so instead of showing an error.
        setNotice(t('Copy writing cancelled. Your text is unchanged.'));
      } else {
        const raw = copyFailure instanceof Error ? copyFailure.message.trim() : '';
        // An empty message produced a silent failure: the button went back to
        // normal and nothing on the screen changed.
        setError(raw || t('Unable to write copy right now.'));
      }
    } finally {
      copyAbortRef.current = null;
      copySnapshotRef.current = null;
      setAnalysisProgress(null);
      setCopyBusy(false);
    }
  }

  function cancelCopy() {
    copyAbortRef.current?.abort();
  }

  function applyCopyResult(
    result: PageCopyResult,
    target: PageData[],
    source: PageData[],
    snapshot: Map<string, Record<PageCopyField, string>>,
  ): PageData[] {
    const latest = copyPagesRef.current ?? source;
    const patches = new Map<string, Partial<Record<PageCopyField, string>>>();
    target.forEach((page, index) => patches.set(page.id, result[index] ?? {}));
    const targetIds = new Set(target.map((page) => page.id));
    const nextPending: Record<string, Partial<Record<PageCopyField, string>>> = {
      ...pendingCopyRef.current,
    };
    const nextAi: Record<string, PageCopyField[]> = { ...aiFilledRef.current };
    const nextStatus: Record<string, 'ai' | 'edited'> = { ...copyStatusRef.current };

    const nextPages = latest.map((page) => {
      if (!targetIds.has(page.id)) {
        return page;
      }
      const patch = patches.get(page.id) ?? {};
      const pageSnapshot: Partial<Record<PageCopyField, string>> = snapshot.get(page.id) ?? {};
      const nextPage = { ...page };
      const aiSet = new Set(nextAi[page.id] ?? []);
      const pendingForPage: Partial<Record<PageCopyField, string>> = {};
      let userEditedInFlight = false;
      COPY_FIELDS.forEach((field) => {
        if ((page[field] ?? '') !== (pageSnapshot[field] ?? '')) {
          userEditedInFlight = true;
        }
      });
      (Object.keys(patch) as PageCopyField[]).forEach((field) => {
        const value = (patch[field] ?? '').trim();
        if (!value) {
          return;
        }
        const snapshotValue = pageSnapshot[field] ?? '';
        if ((page[field] ?? '') !== snapshotValue) {
          // The user typed while the AI was writing: their wording wins and
          // the generated text waits as an unused alternative.
          aiSet.delete(field);
          if (value !== (page[field] ?? '')) {
            pendingForPage[field] = value.slice(0, COPY_FIELD_LIMITS[field]);
          }
        } else {
          nextPage[field] = value.slice(0, COPY_FIELD_LIMITS[field]);
          aiSet.add(field);
        }
      });
      if (Object.keys(pendingForPage).length) {
        nextPending[page.id] = pendingForPage;
      } else {
        delete nextPending[page.id];
      }
      if (aiSet.size) {
        nextAi[page.id] = Array.from(aiSet);
      } else {
        delete nextAi[page.id];
      }
      nextStatus[page.id] = userEditedInFlight ? 'edited' : 'ai';
      return nextPage;
    });

    copyPagesRef.current = nextPages;
    setCopyPages(nextPages);
    pendingCopyRef.current = nextPending;
    setPendingCopy(nextPending);
    aiFilledRef.current = nextAi;
    setAiFilled(nextAi);
    copyStatusRef.current = nextStatus;
    setCopyStatus(nextStatus);
    return nextPages;
  }

  /** Clear every copy field without marking the page as edited. */
  function clearSampleCopy() {
    const cleared = (copyPagesRef.current ?? []).map((page) => ({
      ...page,
      kicker: '',
      title: '',
      deck: '',
      body: '',
      caption: '',
    }));
    // An AI write already in flight should see these empty fields as the new
    // baseline and fill them, instead of treating the clear as a manual edit.
    copySnapshotRef.current?.forEach((_value, pageId) => {
      copySnapshotRef.current?.set(pageId, {
        kicker: '',
        title: '',
        deck: '',
        body: '',
        caption: '',
      });
    });
    copyPagesRef.current = cleared;
    setCopyPages(cleared);
    copyStatusRef.current = {};
    setCopyStatus({});
    pendingCopyRef.current = {};
    setPendingCopy({});
    aiFilledRef.current = {};
    setAiFilled({});
    setError(null);
    setNotice(null);
  }

  /** Apply an AI alternative that was generated but skipped earlier. */
  function applyPendingCopy(pageId: string) {
    const pending = pendingCopyRef.current[pageId];
    if (!pending) {
      return false;
    }
    const entries = COPY_FIELDS.filter((field) => (pending[field] ?? '').trim());
    if (!entries.length) {
      return false;
    }
    const nextAi = { ...aiFilledRef.current };
    const aiSet = new Set(nextAi[pageId] ?? []);
    const latest = copyPagesRef.current ?? [];
    const nextPages = latest.map((page) => {
      if (page.id !== pageId) {
        return page;
      }
      const next = { ...page };
      entries.forEach((field) => {
        next[field] = (pending[field] ?? '').trim().slice(0, COPY_FIELD_LIMITS[field]);
        aiSet.add(field);
      });
      return next;
    });
    if (aiSet.size) {
      nextAi[pageId] = Array.from(aiSet);
    } else {
      delete nextAi[pageId];
    }
    const nextPending = { ...pendingCopyRef.current };
    delete nextPending[pageId];
    copyPagesRef.current = nextPages;
    setCopyPages(nextPages);
    pendingCopyRef.current = nextPending;
    setPendingCopy(nextPending);
    aiFilledRef.current = nextAi;
    setAiFilled(nextAi);
    const target = nextPages.find((page) => page.id === pageId);
    const hasManual =
      Boolean(target) &&
      COPY_FIELDS.some((field) => (target?.[field] ?? '').trim() && !(nextAi[pageId] ?? []).includes(field));
    const nextStatus: Record<string, 'ai' | 'edited'> = {
      ...copyStatusRef.current,
      [pageId]: hasManual ? 'edited' : 'ai',
    };
    copyStatusRef.current = nextStatus;
    setCopyStatus(nextStatus);
    setNotice(t('Applied the earlier AI draft.'));
    return true;
  }

  function usedAssetsForPages(pages: PageData[]): Asset[] {
    const usedIdsInPages = new Set(
      pages.flatMap((page) =>
        Object.values(page.slots).filter((id): id is string => typeof id === 'string'),
      ),
    );
    return Array.from(assetsById.values()).filter((asset) => usedIdsInPages.has(asset.id));
  }

  function isAiFilledField(pageId: string, field: PageCopyField) {
    return aiFilled[pageId]?.includes(field) ?? false;
  }

  function applyHistoryState(snapshot: GuidedHistoryState) {
    applyingHistoryRef.current = true;
    copyPagesRef.current = snapshot.copyPages;
    copyStatusRef.current = snapshot.copyStatus;
    pendingCopyRef.current = snapshot.pendingCopy;
    aiFilledRef.current = snapshot.aiFilled;
    setSelectedIds(snapshot.selectedIds);
    setArrangedPages(snapshot.arrangedPages);
    setCopyPages(snapshot.copyPages);
    setCopyStatus(snapshot.copyStatus);
    setPendingCopy(snapshot.pendingCopy);
    setAiFilled(snapshot.aiFilled);
    setEditingTemplateId(null);
    setEditingPhotosId(null);
    setPhotoDraft([]);
    setCopyEditingTemplateId(null);
    setCopyEditingPhotosId(null);
    setCopyPhotoDraft([]);
    setCopyColorPageId(null);
    setCopyColorAnchor(null);
    pendingMatchRef.current = null;
    if (step === 'copy' && !snapshot.copyPages?.length) {
      setStep('photos');
    }
    setError(null);
  }

  function undo() {
    const history = historyRef.current;
    if (!history?.past.length) {
      return;
    }
    const previous = history.past.pop()!;
    history.future.unshift(history.current);
    history.current = previous;
    history.lastChangeAt = 0;
    history.lastChangeKind = 'structural';
    setHistoryState({ canUndo: history.past.length > 0, canRedo: history.future.length > 0 });
    applyHistoryState(previous);
    setNotice(null);
  }

  function redo() {
    const history = historyRef.current;
    if (!history?.future.length) {
      return;
    }
    const next = history.future.shift()!;
    history.past.push(history.current);
    history.current = next;
    history.lastChangeAt = 0;
    history.lastChangeKind = 'structural';
    setHistoryState({ canUndo: history.past.length > 0, canRedo: history.future.length > 0 });
    applyHistoryState(next);
    setNotice(null);
  }

  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z (or Ctrl+Y) redoes when focus is not
  // inside a field (text inputs keep their own native undo).
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
      } else if (key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, step]);

  function startEditPhotos(targetId: string, currentIds: string[]) {
    setEditingTemplateId(null);
    setPhotoDraft(currentIds);
    setEditingPhotosId((current) => (current === targetId ? null : targetId));
  }

  function startEditTemplate(targetId: string) {
    setEditingPhotosId(null);
    setEditingTemplateId((current) => (current === targetId ? null : targetId));
  }

  /** Large-tile picker: the photo wall's selection was too small to read here. */
  function renderPhotoDialog({
    title,
    draft,
    slotCount,
    onToggle,
    onCancel,
    onApply,
  }: {
    title: string;
    draft: string[];
    slotCount: number;
    onToggle: (id: string) => void;
    onCancel: () => void;
    onApply: () => void;
  }) {
    return (
      <div
        className="layout-editor-overlay"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            onCancel();
          }
        }}
      >
        <div
          ref={photoDialogRef}
          className="guided-photo-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="guided-photo-title"
          tabIndex={-1}
        >
          <header className="layout-editor-header">
            <div className="layout-editor-header__copy">
              <p className="eyebrow">{t('Page photos')}</p>
              <h2 id="guided-photo-title">{title}</h2>
            </div>
            <div className="layout-editor-header__meta">
              <span className="panel-tag">
                {countLabel(draft.length, '1 photo', '%s photos')} / {slotCount}
              </span>
              <CloseIconButton onClick={onCancel} />
            </div>
          </header>
          <div className="guided-photo-dialog__body">
            <div className="guided-photo-dialog__grid">
              {mergedAssets.map((asset) => {
                const id = asset.id;
                const selected = draft.includes(id);
                return (
                  <button
                    key={id}
                    type="button"
                    className={`guided-photo-tile${selected ? ' is-selected' : ''}`}
                    aria-pressed={selected}
                    title={asset.name}
                    onClick={() => onToggle(id)}
                  >
                    <img src={getAssetSource(asset, 'thumb')} alt="" loading="lazy" />
                    <span className="guided-photo-tile__name">{asset.name}</span>
                    {selected ? (
                      <span className="guided-photo-tile__index" aria-hidden="true">
                        {draft.indexOf(id) + 1}
                      </span>
                    ) : null}
                    {selected ? (
                      <span className="guided-photo-tile__check" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
          <footer className="guided-photo-dialog__footer">
            <span className="panel-note">
              {countLabel(draft.length, '1 photo', '%s photos')} / {slotCount}
            </span>
            <div className="guided-photo-dialog__actions">
              <button type="button" className="button button--ghost button--small" onClick={onCancel}>
                {t('Cancel')}
              </button>
              <button
                type="button"
                className="button button--primary button--small"
                disabled={draft.length !== slotCount}
                onClick={onApply}
              >
                {t('Apply')}
              </button>
            </div>
          </footer>
        </div>
      </div>
    );
  }

  function renderPhotoPicker(targetId: string, slotCount: number) {
    const template = arrangedPages.find((page) => page.id === targetId)?.template ?? 'cover';
    return renderPhotoDialog({
      title: t(getTemplateLabel(template)),
      draft: photoDraft,
      slotCount,
      onToggle: (id) => toggleDraftPhoto(id, slotCount),
      onCancel: () => {
        setEditingPhotosId(null);
        setPhotoDraft([]);
      },
      onApply: () => applyPhotosToPage(targetId),
    });
  }

  function renderTemplatePicker(targetId: string, slotCount: number, current: TemplateId) {
    return (
      <InlinePicker className="guided-inline-picker">
        <div className="guided-inline-picker__templates">
          {templatesForSwap(slotCount).map((template) => (
            <button
              key={template}
              type="button"
              className={`guided-inline-template${template === current ? ' is-active' : ''}${
                templateSlotCount(template) !== slotCount ? ' guided-inline-template--other' : ''
              }`}
              title={countLabel(templateSlotCount(template), '1 photo', '%s photos')}
              onClick={() => applyTemplateToPage(targetId, template)}
            >
              <LayoutThumbnail templateId={template} />
              <span>{t(getTemplateLabel(template))}</span>
            </button>
          ))}
        </div>
      </InlinePicker>
    );
  }

  function startCopySwapTemplate(pageId: string) {
    setCopyEditingPhotosId(null);
    setCopyEditingTemplateId((current) => (current === pageId ? null : pageId));
  }

  function startCopySwapPhotos(page: PageData) {
    setCopyEditingTemplateId(null);
    setCopyPhotoDraft(Object.values(page.slots).filter((id): id is string => typeof id === 'string'));
    setCopyEditingPhotosId((current) => (current === page.id ? null : page.id));
  }

  function toggleCopyDraftPhoto(assetId: string, limit: number) {
    setCopyPhotoDraft((current) => {
      if (current.includes(assetId)) {
        return current.filter((id) => id !== assetId);
      }
      if (current.length >= limit) {
        return [...current.slice(1), assetId];
      }
      return [...current, assetId];
    });
  }

  /**
   * Copy pages and studio plan entries are parallel lists: the plan stores what
   * the photos step edited, the copy pages hold text/theme. Changes made in the
   * copy step (template, photos, theme) are written back into the plan so going
   * back to the photos step never loses them.
   */
  function updatePlanPageForCopyPage(pageId: string, updater: (spec: GuidedPageSpec) => GuidedPageSpec) {
    const index = (copyPagesRef.current ?? []).findIndex((page) => page.id === pageId);
    if (index < 0) {
      return;
    }
    setArrangedPages((current) => {
      if (index >= current.length) {
        return current;
      }
      return current.map((spec, entryIndex) => (entryIndex === index ? updater(spec) : spec));
    });
  }

  function slotsToAssetIds(page: PageData): string[] {
    return getPageSlotOrder(page)
      .map((slot) => page.slots[slot])
      .filter((id): id is string => typeof id === 'string');
  }

  function changeCopyTemplate(pageId: string, template: TemplateId) {
    const current = copyPagesRef.current ?? [];
    const target = current.find((page) => page.id === pageId);
    if (!target) {
      return;
    }
    const updated = remapPageToTemplate(target, template);
    const next = current.map((page) => (page.id === pageId ? updated : page));
    copyPagesRef.current = next;
    setCopyPages(next);
    updatePlanPageForCopyPage(pageId, (spec) => ({
      ...spec,
      template,
      assetIds: slotsToAssetIds(updated),
      theme: updated.theme,
    }));
    setCopyStatus((status) => {
      const nextStatus = { ...status, [pageId]: 'edited' as const };
      copyStatusRef.current = nextStatus;
      return nextStatus;
    });
    setCopyEditingTemplateId(null);
  }

  function applyCopyPhotos(pageId: string) {
    const page = (copyPagesRef.current ?? []).find((entry) => entry.id === pageId);
    if (!page) {
      return;
    }
    const slots = getPageSlotOrder(page);
    if (copyPhotoDraft.length !== slots.length) {
      return;
    }
    const updated: PageData = {
      ...page,
      slots: Object.fromEntries(slots.map((slot, index) => [slot, copyPhotoDraft[index] ?? null])),
    };
    const next = (copyPagesRef.current ?? []).map((entry) => (entry.id === pageId ? updated : entry));
    copyPagesRef.current = next;
    setCopyPages(next);
    updatePlanPageForCopyPage(pageId, (spec) => ({
      ...spec,
      assetIds: slotsToAssetIds(updated),
    }));
    setCopyStatus((current) => {
      const nextStatus = { ...current, [pageId]: 'edited' as const };
      copyStatusRef.current = nextStatus;
      return nextStatus;
    });
    setCopyEditingPhotosId(null);
    setCopyPhotoDraft([]);
  }

  function applyCopyTheme(pageId: string, nextTheme: PageThemeId, all = false) {
    const current = copyPagesRef.current ?? [];
    const next = current.map((page) =>
      all || page.id === pageId ? { ...page, theme: nextTheme } : page,
    );
    copyPagesRef.current = next;
    setCopyPages(next);
    setArrangedPages((planPages) =>
      planPages.map((spec, index) => {
        const copyPage = current[index];
        if (!copyPage) {
          return spec;
        }
        if (!all && copyPage.id !== pageId) {
          return spec;
        }
        return { ...spec, theme: nextTheme };
      }),
    );
    setCopyColorPageId(null);
    setCopyColorAnchor(null);
    setNotice(t('Applied %s to this page.').replace('%s', t(pageThemeMeta[nextTheme].label)));
  }

  function toggleCopyColorPicker(event: ReactMouseEvent<HTMLButtonElement>, pageId: string) {
    event.stopPropagation();
    if (copyColorPageId === pageId) {
      setCopyColorPageId(null);
      setCopyColorAnchor(null);
      return;
    }
    copyColorButtonRef.current = event.currentTarget;
    setCopyColorAnchor(computeColorPopoverAnchor(event.currentTarget.getBoundingClientRect()));
    setCopyColorPageId(pageId);
  }

  function renderCopyTemplatePicker(page: PageData) {
    const slotCount = getPageSlotOrder(page).length;
    return (
      <InlinePicker className="guided-inline-picker">
        <div className="guided-inline-picker__templates">
          {templatesForSwap(slotCount).map((template) => (
            <button
              key={template}
              type="button"
              className={`guided-inline-template${template === page.template ? ' is-active' : ''}${
                templateSlotCount(template) !== slotCount ? ' guided-inline-template--other' : ''
              }`}
              title={countLabel(templateSlotCount(template), '1 photo', '%s photos')}
              onClick={() => changeCopyTemplate(page.id, template)}
            >
              <LayoutThumbnail templateId={template} />
              <span>{t(getTemplateLabel(template))}</span>
            </button>
          ))}
        </div>
      </InlinePicker>
    );
  }

  function renderCopyPhotoPicker(page: PageData) {
    const slotCount = getPageSlotOrder(page).length;
    return renderPhotoDialog({
      title: t(getTemplateLabel(page.template)),
      draft: copyPhotoDraft,
      slotCount,
      onToggle: (id) => toggleCopyDraftPhoto(id, slotCount),
      onCancel: () => {
        setCopyEditingPhotosId(null);
        setCopyPhotoDraft([]);
      },
      onApply: () => applyCopyPhotos(page.id),
    });
  }

  useEffect(() => {
    if (!editingPhotosId && !copyEditingPhotosId && !previewOpen) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setEditingPhotosId(null);
        setPhotoDraft([]);
        setCopyEditingPhotosId(null);
        setCopyPhotoDraft([]);
        setPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingPhotosId, copyEditingPhotosId, previewOpen]);

  function renderOrientationFilter() {
    return (
      <div className="guided-photo-filter" role="group" aria-label={t('Filter photos by orientation')}>
        {(['all', 'landscape', 'portrait', 'square'] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={`ai-style-pill${photoOrientationFilter === value ? ' is-active' : ''}`}
            aria-pressed={photoOrientationFilter === value}
            onClick={() => setPhotoOrientationFilter(value)}
          >
            {value === 'all'
              ? t('All')
              : value === 'landscape'
                ? t('Landscape')
                : value === 'portrait'
                  ? t('Portrait')
                  : t('Square')}
          </button>
        ))}
      </div>
    );
  }

  function goTo(next: GuidedStep) {
    if (next === 'copy') {
      // Rebuilding from the plan would discard every page the model has
      // already written; only pages whose layout changed start over.
      runCopyMerge();
      setCopyEditingTemplateId(null);
      setCopyEditingPhotosId(null);
      setCopyPhotoDraft([]);
    } else {
      setEditingTemplateId(null);
      setEditingPhotosId(null);
      setPhotoDraft([]);
    }
    setCopyColorPageId(null);
    setCopyColorAnchor(null);
    setError(null);
    setNotice(null);
    setStep(next);
  }

  function runCopyMerge() {
    setCopyPages((current) => {
      const next = mergeGuidedCopyPages(current, plan, { createPageId, theme });
      copyPagesRef.current = next;
      return next;
    });
  }

  function resetStudio() {
    setStep('photos');
    setSelectedIds([]);
    setArrangedPages([]);
    setEditingTemplateId(null);
    setEditingPhotosId(null);
    setPhotoDraft([]);
    setCopyPages(null);
    copyPagesRef.current = null;
    setCopyStatus({});
    copyStatusRef.current = {};
    setPendingCopy({});
    pendingCopyRef.current = {};
    setAiFilled({});
    aiFilledRef.current = {};
    setError(null);
    setNotice(null);
  }

  function finish() {
    const finalPages = copyPagesRef.current ?? buildGuidedPages(plan, { createPageId, theme });
    if (!finalPages.length) {
      setError(t('Place at least one page before finishing.'));
      return;
    }
    finishedRef.current = true;
    try {
      window.localStorage.removeItem(`finalfolio-guided-draft-v1:${storageKey}`);
    } catch {
      // Ignore storage failures; closing the studio still applies the pages.
    }
    onApply(finalPages, usedAssetsForPages(finalPages));
  }

  // Close the page colour popover on an outside click, Escape or resize.
  useEffect(() => {
    if (!copyColorPageId) {
      return undefined;
    }
    const closePicker = () => {
      setCopyColorPageId(null);
      setCopyColorAnchor(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePicker();
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.guided-color-popover') && !target?.closest('.guided-color-action')) {
        closePicker();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', closePicker);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', closePicker);
    };
  }, [copyColorPageId]);

  function renderPoolTile(
    item: (typeof poolItems)[number],
    inUsedTray = false,
  ) {
    const importing = Boolean(item.photo && importingIds.has(item.photo.id));
    const selected = item.photo
      ? remoteSelected.has(item.photo.id) || selectedSet.has(item.asset.id)
      : selectedSet.has(item.asset.id);
    return (
      <div
        key={item.key}
        className={`guided-photo-cell${inUsedTray ? ' guided-photo-cell--used' : ''}`}
        data-marquee-id={item.photo ? '' : `asset:${item.asset.id}`}
      >
        <PhotoTile
          asset={item.asset}
          selected={selected}
          used={usedIds.has(item.asset.id)}
          disabled={importing}
          onToggle={() => togglePoolItem(item)}
        />
        {importing ? (
          <span className="ai-library-item__importing" role="status">
            <span className="ai-library-item__spinner" aria-hidden="true" />
            {t('Importing…')}
          </span>
        ) : null}
      </div>
    );
  }

  if (!open) {
    return null;
  }

  const stepCounts: Record<GuidedStep, number> = {
    photos: pageCount,
    copy: copyPages?.length ?? 0,
  };
  const copyColorPage = copyColorPageId
    ? (copyPages ?? []).find((page) => page.id === copyColorPageId) ?? null
    : null;

  return (
    <div className="guided-screen" role="region" aria-label={t('Guided folio')}>
      <header className="guided-screen__header">
        <div className="guided-screen__intro">
          <p className="eyebrow">{t('Guided folio')}</p>
          <h1>{t('Build a folio from your photos')}</h1>
        </div>
        <div className="segmented-control segmented-control--steps" role="tablist" aria-label={t('Guided steps')}>
          {GUIDED_STEPS.map((entry, index) => (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={step === entry}
              className={step === entry ? 'is-active' : ''}
              disabled={entry === 'copy' && pageCount === 0}
              onClick={() => {
                if (entry === step) {
                  return;
                }
                if (entry === 'copy' && pageCount === 0) {
                  return;
                }
                goTo(entry);
              }}
            >
              <span className="guided-step__index">{index + 1}</span>
              <span className="guided-step__label">{t(STEP_LABELS[entry])}</span>
              {stepCounts[entry] ? <span className="guided-step__count">{stepCounts[entry]}</span> : null}
            </button>
          ))}
        </div>
        <div className="guided-screen__actions">
          <button
            type="button"
            className="button button--ghost button--icon guided-icon-button"
            aria-label={t('Undo')}
            title={t('Undo (Ctrl+Z)')}
            disabled={!historyState.canUndo}
            onClick={undo}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 4 3 7l3 3" />
              <path d="M3 7h5.8a3.5 3.5 0 0 1 0 7H5.5" />
            </svg>
          </button>
          <button
            type="button"
            className="button button--ghost button--icon guided-icon-button"
            aria-label={t('Redo')}
            title={t('Redo (Ctrl+Shift+Z)')}
            disabled={!historyState.canRedo}
            onClick={redo}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 4l3 3-3 3" />
              <path d="M13 7H7.2a3.5 3.5 0 0 0 0 7h2.3" />
            </svg>
          </button>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={!pageCount && !copyPages?.length}
            onClick={() => setPreviewOpen(true)}
          >
            {t('Preview')}
          </button>
          <button type="button" className="button button--ghost button--small" onClick={onUseTemplates}>
            {t('Start from a template')}
          </button>
          <button type="button" className="button button--ghost button--small" onClick={onClose}>
            {t('Exit')}
          </button>
        </div>
        {!signedIn ? (
          <div className="guided-guest-banner" role="status">
            <span>
              {t('You are not signed in. Sign in to save your progress, share this folio, and use AI tools.')}
            </span>
            <button type="button" className="button button--primary button--small" onClick={onRequestSignIn}>
              {t('Sign in')}
            </button>
          </div>
        ) : null}
      </header>

      <div className="guided-screen__body">
        {step === 'photos' ? (
          <div className="guided-layout">
            <div className="guided-layout__main">
              <section className="guided-pool-panel">
                <div className="guided-section-heading">
                  <div>
                    <h2>{t('Photos')}</h2>
                    <p className="panel-note">
                      {t('Pick photos and the layouts update as you go. Click again to clear, Shift to select a range. Used photos stay selectable.')}
                    </p>
                  </div>
                </div>

                {/* The two ways to add photos are the first controls on the
                    screen, not a pair of micro buttons in the heading. */}
                <div className="guided-import">
                  <label className="button button--primary guided-import__button">
                    {busy ? t('Uploading…') : t('Upload photos')}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                      multiple
                      className="sr-only"
                      disabled={busy}
                      aria-label={t('Upload photos')}
                      onChange={(event) => {
                        const input = event.currentTarget;
                        const files = Array.from(input.files ?? []);
                        input.value = '';
                        void handleUpload(files);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="button button--ghost guided-import__button"
                    aria-expanded={urlOpen}
                    onClick={() => setUrlOpen((current) => !current)}
                  >
                    {t('Import from URL')}
                  </button>
                  {unalbumHasMore ? (
                    <button
                      type="button"
                      className="button button--ghost guided-import__button"
                      disabled={unalbumLoading}
                      onClick={() => void onLoadMoreUnalbum()}
                    >
                      {unalbumLoading ? t('Loading…') : t('Load more UnAlbum photos')}
                    </button>
                  ) : null}
                  <span className="guided-import__hint">
                    {t('JPEG, PNG, WebP or AVIF. You can also drop files onto the photo grid.')}
                  </span>
                </div>
                {failedUploadCount > 0 ? (
                  <div className="upload-retry guided-upload-retry" role="status">
                    <span>
                      {countLabel(failedUploadCount, '1 photo did not upload.', '%s photos did not upload.')}
                    </span>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={busy}
                      onClick={() => void handleRetryFailedUploads()}
                    >
                      {t('Retry')}
                    </button>
                  </div>
                ) : null}

                <div className="guided-toolbar">
                  {renderOrientationFilter()}
                  <div className="guided-toolbar__end">
                    <span className="panel-tag">{countLabel(pickedCount, '1 selected', '%s selected')}</span>
                    <button
                      type="button"
                      className="button button--ghost button--micro"
                      disabled={!pickedCount}
                      onClick={() => {
                        pendingMatchRef.current = null;
                        setSelectedIds([]);
                        remoteSelectedRef.current = new Set();
                        setRemoteSelected(new Set());
                      }}
                    >
                      {t('Clear')}
                    </button>
                  </div>
                </div>

                {urlOpen ? (
                  <InlinePicker className="guided-url-row">
                    <label className="field">
                      <span>{t('Image URLs')}</span>
                      <textarea
                        rows={3}
                        value={urlValue}
                        onChange={(event) => setUrlValue(event.target.value)}
                        placeholder={t('One image URL per line')}
                        disabled={busy}
                      />
                    </label>
                    <button type="button" className="button button--primary button--small" disabled={!urlValue.trim() || busy} onClick={() => void handleUrlImport()}>
                      {busy ? t('Importing…') : t('Import URL')}
                    </button>
                  </InlinePicker>
                ) : null}

                <div
                  className={`guided-pool${fileDropActive ? ' is-file-drop' : ''}`}
                  role="listbox"
                  aria-multiselectable="true"
                  aria-label={t('Photos to place')}
                  onDragOver={(event) => {
                    if (!Array.from(event.dataTransfer.types).includes('Files')) {
                      return;
                    }
                    event.preventDefault();
                    setFileDropActive(true);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      return;
                    }
                    setFileDropActive(false);
                  }}
                  onDrop={(event) => {
                    const files = Array.from(event.dataTransfer.files ?? []);
                    setFileDropActive(false);
                    if (!files.length) {
                      return;
                    }
                    event.preventDefault();
                    void handleUpload(files);
                  }}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
                      event.preventDefault();
                      setSelectedIds(
                        unusedPoolItems
                          .filter((item) => !item.photo)
                          .map((item) => item.asset.id),
                      );
                    } else if (event.key === 'Escape') {
                      pendingMatchRef.current = null;
                      setSelectedIds([]);
                    }
                  }}
                >
                  {unusedPoolItems.length ? (
                    <MarqueeGrid
                      className="ai-library-grid guided-photo-grid"
                      onMarquee={(ids) => {
                        setSelectedIds((current) => {
                          const next = [...current];
                          ids.forEach((id) => {
                            if (id.startsWith('unalbum:')) {
                              return;
                            }
                            const assetId = id.slice('asset:'.length);
                            if (!next.includes(assetId)) {
                              next.push(assetId);
                            }
                          });
                          return next;
                        });
                      }}
                    >
                      {unusedPoolItems.map((item) => renderPoolTile(item))}
                    </MarqueeGrid>
                  ) : filteredPoolItems.length ? (
                    <div className="ai-library-empty">
                      <strong>{t('Every photo is already placed.')}</strong>
                      <p className="panel-note">{t('Open Used photos below to reuse one.')}</p>
                    </div>
                  ) : poolItems.length ? (
                    <div className="ai-library-empty">
                      <strong>{t('No photos match this filter.')}</strong>
                      <p className="panel-note">{t('Choose another orientation or All.')}</p>
                    </div>
                  ) : (
                    <div className="ai-library-empty">
                      <strong>{t('No photos yet')}</strong>
                      <p className="panel-note">{t('Upload from this device, import a URL, or connect UnAlbum to start.')}</p>
                    </div>
                  )}

                  {fileDropActive ? (
                    <div className="guided-dropzone" aria-hidden="true">
                      <strong>{t('Drop photos to upload')}</strong>
                    </div>
                  ) : null}
                </div>

                {usedPoolItems.length ? (
                  <div className="guided-used">
                    <button
                      type="button"
                      className="guided-used__toggle"
                      aria-expanded={usedOpen}
                      onClick={() => setUsedOpen((current) => !current)}
                    >
                      <span>
                        {t('Used photos (%s)').replace('%s', String(usedPoolItems.length))}
                      </span>
                      <span aria-hidden="true">{usedOpen ? '−' : '+'}</span>
                    </button>
                    {usedOpen ? (
                      <div
                        className="guided-pool--used"
                        role="listbox"
                        aria-multiselectable="true"
                        aria-label={t('Used photos')}
                      >
                        <MarqueeGrid
                          className="ai-library-grid guided-photo-grid"
                          onMarquee={(ids) => {
                            setSelectedIds((current) => {
                              const next = [...current];
                              ids.forEach((id) => {
                                if (id.startsWith('unalbum:')) {
                                  return;
                                }
                                const assetId = id.slice('asset:'.length);
                                if (!next.includes(assetId)) {
                                  next.push(assetId);
                                }
                              });
                              return next;
                            });
                          }}
                        >
                          {usedPoolItems.map((item) => renderPoolTile(item, true))}
                        </MarqueeGrid>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>

              <section className="guided-recommend">
                <div className="guided-section-heading">
                  <div>
                    <h2>{t('Recommended layouts')}</h2>
                    <p className="panel-note">
                      {pickedCount
                        ? t('Containers that hold %s').replace('%s', countLabel(pickedCount, '1 photo', '%s photos'))
                        : !assetsById.size
                          ? t('Upload photos and the layouts that fit them appear here.')
                          : unplacedIds.length
                            ? t('Select photos above to see the layouts that fit them.')
                            : t('All photos are placed. Click a used photo to reuse it.')}
                    </p>
                  </div>
                  <div className="guided-inline-actions">
                    <button type="button" className="button button--ghost button--small" disabled={!unplacedIds.length} onClick={() => void autoArrange()}>
                      {t('Arrange the rest')}
                    </button>
                  </div>
                </div>

                <div className="guided-recommend__scroll">
                  <div className="guided-template-grid">
                    {pickedCount > 4
                      ? combinationPreviews.map(({ sizes, pages }) => {
                          const combo = (pages.length
                            ? pages.map((page) => page.template)
                            : sizes.map((size) => templatesForSlotCount(size)[0])
                          ).filter((template): template is TemplateId => Boolean(template));
                          if (!combo.length) {
                            return null;
                          }
                          const multi = sizes.length > 1;
                          return (
                            <button
                              key={sizes.join('-')}
                              type="button"
                              className={`guided-template${multi ? ' guided-template--multi' : ''}`}
                              onClick={() => (multi ? matchSizes(sizes) : matchTemplate(combo[0]))}
                            >
                              <span className="guided-template__pages">
                                {combo.map((template, index) => (
                                  <span className="guided-template__page" key={`${template}-${index}`}>
                                    <LayoutThumbnail templateId={template} />
                                  </span>
                                ))}
                              </span>
                              <span className="guided-template__name">
                                {multi ? sizes.join(' + ') : t(getTemplateLabel(combo[0]))}
                              </span>
                              <small>
                                {multi
                                  ? countLabel(sizes.length, '1 page', '%s pages')
                                  : countLabel(
                                      combo.reduce((sum, template) => sum + templateSlotCount(template), 0),
                                      '1 photo',
                                      '%s photos',
                                    )}
                              </small>
                            </button>
                          );
                        })
                      : recommendations.map((template) => (
                          <button
                            key={template}
                            type="button"
                            className="guided-template"
                            onClick={() => matchTemplate(template)}
                          >
                            <span className="guided-template__pages">
                              <span className="guided-template__page">
                                <LayoutThumbnail templateId={template} />
                              </span>
                            </span>
                            <span className="guided-template__name">{t(getTemplateLabel(template))}</span>
                            <small>{countLabel(pickedCount, '1 photo', '%s photos')}</small>
                          </button>
                        ))}
                  </div>
                </div>
              </section>
            </div>

            <aside className="guided-results" aria-label={t('Arranged pages')}>
              <div className="guided-section-heading">
                <div>
                  <h2>{t('Arranged pages')}</h2>
                  <p className="panel-note">
                    {countLabel(pageCount, '1 page', '%s pages')} · {t('%s used').replace('%s', String(usedCount))}
                  </p>
                </div>
              </div>

              <div className="guided-results__list">
                {arrangedPages.map((page, index) => {
                  const pageId = page.id ?? `page-${index}`;
                  return (
                    <article
                      className={`guided-result-card magazine-page--theme-${page.theme ?? theme}${draggedPageId === pageId ? ' is-dragging' : ''}`}
                      key={pageId}
                      data-page-id={pageId}
                      onDragOver={(event) => handlePageDragOver(event, pageId)}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDraggedPageId(null);
                      }}
                    >
                      <header className="guided-result-card__head">
                        <span
                          className="guided-drag-handle"
                          draggable
                          role="button"
                          tabIndex={0}
                          aria-label={t('Drag to reorder pages')}
                          title={t('Drag to reorder pages')}
                          onDragStart={(event) => {
                            setDraggedPageId(pageId);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', pageId);
                          }}
                          onDragEnd={() => setDraggedPageId(null)}
                          onKeyDown={(event) => {
                            if (event.key === 'ArrowUp' && (event.altKey || event.metaKey)) {
                              event.preventDefault();
                              moveArrangedPage(pageId, -1);
                            }
                            if (event.key === 'ArrowDown' && (event.altKey || event.metaKey)) {
                              event.preventDefault();
                              moveArrangedPage(pageId, 1);
                            }
                          }}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                            <circle cx="6" cy="4" r="1" />
                            <circle cx="10" cy="4" r="1" />
                            <circle cx="6" cy="8" r="1" />
                            <circle cx="10" cy="8" r="1" />
                            <circle cx="6" cy="12" r="1" />
                            <circle cx="10" cy="12" r="1" />
                          </svg>
                        </span>
                        <span className="guided-result-card__index">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <strong>{t(getTemplateLabel(page.template))}</strong>
                        <span className="guided-result-card__meta">
                          {countLabel(page.assetIds.length, '1 photo', '%s photos')}
                        </span>
                        <button
                          type="button"
                          className="button button--ghost button--icon guided-icon-button"
                          aria-label={t('Move page earlier')}
                          title={t('Move page earlier')}
                          disabled={index === 0}
                          onClick={() => moveArrangedPage(pageId, -1)}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                            <path d="M4 10l4-4 4 4" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="button button--ghost button--icon guided-icon-button"
                          aria-label={t('Move page later')}
                          title={t('Move page later')}
                          disabled={index === arrangedPages.length - 1}
                          onClick={() => moveArrangedPage(pageId, 1)}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                            <path d="M4 6l4 4 4-4" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="button button--ghost button--icon guided-icon-button"
                          aria-label={t('Remove from arranged pages')}
                          title={t('Remove from arranged pages')}
                          onClick={() => removeArrangedPage(pageId)}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                            <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                          </svg>
                        </button>
                      </header>
                      <div className="guided-result-card__media">
                        <span className="guided-result-card__layout">
                          <LayoutThumbnail templateId={page.template} />
                        </span>
                        <span className="guided-result-card__photos">
                          {page.assetIds.map((id) => (
                            <ResultPhoto key={id} asset={assetsById.get(id)} />
                          ))}
                        </span>
                      </div>
                      <div className="guided-result-card__actions">
                        <button
                          type="button"
                          aria-pressed={editingPhotosId === pageId}
                          className={`button button--ghost button--micro${editingPhotosId === pageId ? ' is-active' : ''}`}
                          onClick={() => startEditPhotos(pageId, page.assetIds)}
                        >
                          {t('Swap photos')}
                        </button>
                        <button
                          type="button"
                          aria-pressed={editingTemplateId === pageId}
                          className={`button button--ghost button--micro${editingTemplateId === pageId ? ' is-active' : ''}`}
                          onClick={() => startEditTemplate(pageId)}
                        >
                          {t('Swap template')}
                        </button>
                        <label className="guided-result-card__section">
                          <span>{t('Chapter')}</span>
                          <input
                            value={page.section ?? ''}
                            maxLength={60}
                            placeholder={t('Chapter name (optional)')}
                            aria-label={t('Chapter name (optional)')}
                            onChange={(event) => renameArrangedPage(pageId, event.target.value)}
                          />
                        </label>
                      </div>
                      {editingPhotosId === pageId ? renderPhotoPicker(pageId, page.assetIds.length) : null}
                      {editingTemplateId === pageId
                        ? renderTemplatePicker(pageId, page.assetIds.length, page.template)
                        : null}
                    </article>
                  );
                })}

                {!arrangedPages.length ? (
                  <div className="guided-empty-hint">
                    <strong>{t('How it works')}</strong>
                    <ol>
                      <li>{t('Select photos in the library.')}</li>
                      <li>{t('Pick a layout that holds that many photos.')}</li>
                      <li>{t('The matched page lands here and can be adjusted at any time.')}</li>
                    </ol>
                  </div>
                ) : null}

                {pickedCount ? (
                  <p className="panel-note guided-shelf-hint">
                    {t('%s selected — choose a layout to add it to the pages.').replace('%s', String(pickedCount))}
                  </p>
                ) : null}
              </div>
            </aside>
          </div>
        ) : null}

        {step === 'copy' ? (
          <div className="guided-copy">
            <div className="guided-section-heading">
              <div>
                <h2>{t('Copy & style')}</h2>
                <p className="panel-note">{t('The layout is set. Fill the text, or let AI write a first draft from the photos.')}</p>
                {copyBusy && analysisProgress ? (
                  <p className="panel-note guided-copy-progress" role="status">
                    {t('Describing photos %s/%s…')
                      .replace('%s', String(analysisProgress.done))
                      .replace('%s', String(analysisProgress.total))}
                  </p>
                ) : copyBusy ? (
                  <p className="panel-note guided-copy-progress" role="status">
                    {(copyTargetCount === 1
                      ? t('Writing 1 page… %ss')
                      : t('Writing %s pages… %ss').replace('%s', String(copyTargetCount))
                    ).replace('%s', String(copyElapsed))}
                  </p>
                ) : null}
              </div>
              <div className="guided-section-heading__actions">
                {hasSampleCopy ? (
                  <button type="button" className="button button--ghost button--small" onClick={clearSampleCopy}>
                    {t('Clear sample copy')}
                  </button>
                ) : null}
                {copyBusy ? (
                  <button type="button" className="button button--ghost button--small" onClick={cancelCopy}>
                    {t('Cancel')}
                  </button>
                ) : null}
                {signedIn ? (
                  <button
                    type="button"
                    className="button button--primary button--small button--ai"
                    disabled={copyBusy || !copyPages?.length}
                    onClick={() => void writeCopy()}
                  >
                    {copyBusy ? (analysisProgress ? t('Preparing…') : t('Writing…')) : t('Write with AI')}
                  </button>
                ) : (
                  <button type="button" className="button button--primary button--small" onClick={onRequestSignIn}>
                    {t('Sign in to use AI')}
                  </button>
                )}
              </div>
            </div>
            <div
              className="guided-text-scroll"
              onFocusCapture={(event) => {
                const container = event.currentTarget;
                const field = (event.target as HTMLElement).closest('.guided-field') as HTMLElement | null;
                if (!field) {
                  return;
                }
                // Keep the focused field in the middle of the copy area so the
                // form can be filled without dragging a scrollbar.
                const containerRect = container.getBoundingClientRect();
                const fieldRect = field.getBoundingClientRect();
                container.scrollBy({
                  top: fieldRect.top - containerRect.top - (containerRect.height - fieldRect.height) / 2,
                  behavior: 'smooth',
                });
              }}
            >
              <MasonryGrid className="guided-masonry">
                {(copyPages ?? []).map((page, index) => {
                  const fields = copyFieldsForTemplate(page.template);
                  const status = copyStatus[page.id] ?? 'empty';
                  const pendingForPage = pendingCopy[page.id];
                  const hasPendingCopy = Boolean(
                    pendingForPage && COPY_FIELDS.some((field) => (pendingForPage[field] ?? '').trim()),
                  );
                  const styleTheme = page.theme ?? theme;
                  const photoIds = Object.values(page.slots).filter(
                    (id): id is string => typeof id === 'string',
                  );
                  return (
                    <article
                      className={`guided-text-card magazine-page--theme-${styleTheme} is-${status}`}
                      key={page.id}
                    >
                      <header className="guided-text-card__head">
                        <span className="guided-text-card__index">{String(index + 1).padStart(2, '0')}</span>
                        <div className="guided-text-card__title">
                          <strong>{t(getTemplateLabel(page.template))}</strong>
                          <span>
                            {countLabel(photoIds.length, '1 photo', '%s photos')}
                            {page.section ? ` · ${page.section}` : ''}
                          </span>
                        </div>
                        <span className={`guided-copy-status is-${status}`}>
                          {status === 'edited' ? t('Edited') : status === 'ai' ? t('AI draft') : t('Not written')}
                        </span>
                      </header>
                      <div className="guided-text-card__media">
                        <span className="guided-text-card__thumb">
                          <LayoutThumbnail templateId={page.template} />
                        </span>
                        <span className="guided-text-card__photos">
                          {photoIds.map((id) => (
                            <ResultPhoto key={id} asset={assetsById.get(id)} />
                          ))}
                        </span>
                      </div>
                      <div className="guided-text-card__actions">
                        <button
                          type="button"
                          aria-pressed={copyEditingTemplateId === page.id}
                          className={`button button--ghost button--micro${copyEditingTemplateId === page.id ? ' is-active' : ''}`}
                          onClick={() => startCopySwapTemplate(page.id)}
                        >
                          {t('Swap template')}
                        </button>
                        <button
                          type="button"
                          aria-pressed={copyEditingPhotosId === page.id}
                          className={`button button--ghost button--micro${copyEditingPhotosId === page.id ? ' is-active' : ''}`}
                          onClick={() => startCopySwapPhotos(page)}
                        >
                          {t('Swap photos')}
                        </button>
                        <button
                          type="button"
                          className="button button--ghost button--micro button--ai"
                          disabled={(!signedIn && !hasPendingCopy) || (copyBusy && !hasPendingCopy)}
                          onClick={() => {
                            if (hasPendingCopy) {
                              applyPendingCopy(page.id);
                              return;
                            }
                            void writeCopy([page.id]);
                          }}
                          title={
                            hasPendingCopy
                              ? t('Use the AI wording from your last write')
                              : signedIn
                                ? t('Regenerate this page copy')
                                : t('Sign in to use AI')
                          }
                        >
                          {t('Regenerate copy')}
                        </button>
                        <button
                          type="button"
                          className={`button button--ghost button--micro guided-color-action${copyColorPageId === page.id ? ' is-active' : ''}`}
                          aria-pressed={copyColorPageId === page.id}
                          title={t('Background color')}
                          onClick={(event) => toggleCopyColorPicker(event, page.id)}
                        >
                          <span
                            className={`guided-color-button__swatch theme-card__swatch--${styleTheme}`}
                            aria-hidden="true"
                          />
                          {t('Background color')}
                        </button>
                      </div>
                      {copyEditingTemplateId === page.id ? renderCopyTemplatePicker(page) : null}
                      {copyEditingPhotosId === page.id ? renderCopyPhotoPicker(page) : null}
                      <div className="guided-text-card__fields">
                        {fields.map((field) => (
                          <label
                            className={`guided-field${isAiFilledField(page.id, field) ? ' is-ai-filled' : ''}`}
                            key={field}
                          >
                            <span className="guided-field__meta">
                              <span className="guided-field__label">{t(COPY_FIELD_LABELS[field])}</span>
                              <span className="guided-field__count">
                                {String(page[field] ?? '').length}/{COPY_FIELD_LIMITS[field]}
                              </span>
                            </span>
                            {field === 'body' ? (
                              <textarea
                                className="guided-field__control"
                                rows={3}
                                value={page.body}
                                maxLength={COPY_FIELD_LIMITS.body}
                                onChange={(event) => updateCopy(page.id, field, event.target.value)}
                              />
                            ) : (
                              <input
                                className="guided-field__control"
                                value={page[field] ?? ''}
                                maxLength={COPY_FIELD_LIMITS[field]}
                                onChange={(event) => updateCopy(page.id, field, event.target.value)}
                              />
                            )}
                          </label>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </MasonryGrid>
            </div>
            <div className="guided-style-bar">
              <label className="guided-radius-control">
                <span>{t('Corner radius')}</span>
                <input
                  type="range"
                  min={PROJECT_FRAME_RADIUS_MIN}
                  max={PROJECT_FRAME_RADIUS_MAX}
                  step={1}
                  value={frameRadius}
                  aria-label={t('Corner radius')}
                  onChange={(event) => onFrameRadiusChange(Number(event.target.value))}
                />
                <output>{frameRadius}px</output>
              </label>
            </div>
          </div>
        ) : null}
      </div>

      {copyColorPageId && copyColorAnchor && copyColorPage ? (
        <div
          className="page-color-popover guided-color-popover"
          role="group"
          aria-label={t('Paper color')}
          style={{ left: copyColorAnchor.left, top: copyColorAnchor.top }}
        >
          <div className="page-color-popover__swatches">
            {pageThemeOrder.map((themeId) => (
              <button
                key={themeId}
                type="button"
                className={`page-color-popover__swatch theme-card__swatch--${themeId}${
                  copyColorPage.theme === themeId ? ' is-active' : ''
                }`}
                title={t(pageThemeMeta[themeId].label)}
                aria-label={t(pageThemeMeta[themeId].label)}
                aria-pressed={copyColorPage.theme === themeId}
                onClick={() => applyCopyTheme(copyColorPage.id, themeId)}
              >
                {copyColorPage.theme === themeId ? (
                  <span className="page-color-popover__check" aria-hidden="true">
                    ✓
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="page-color-popover__apply-all"
            onClick={() => applyCopyTheme(copyColorPage.id, copyColorPage.theme, true)}
          >
            {t('Apply to all pages')}
          </button>
        </div>
      ) : null}

      {previewOpen ? (
        <div
          className="layout-editor-overlay guided-preview-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setPreviewOpen(false);
            }
          }}
        >
          <div
            ref={previewDialogRef}
            className="guided-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="guided-preview-title"
            tabIndex={-1}
          >
            <header className="layout-editor-header">
              <div className="layout-editor-header__copy">
                <p className="eyebrow">{t('Guided folio')}</p>
                <h2 id="guided-preview-title">{t('Preview your folio')}</h2>
              </div>
              <div className="layout-editor-header__meta">
                <span className="panel-tag">
                  {countLabel(previewPages.length, '1 page', '%s pages')}
                </span>
                <CloseIconButton onClick={() => setPreviewOpen(false)} />
              </div>
            </header>
            <div className="guided-preview-dialog__body">
              {previewPages.length ? (
                <div className="guided-preview-grid">
                  {previewPages.map((page, index) => (
                    <figure className="guided-preview-card" key={page.id}>
                      <div className="magazine-sheet magazine-sheet--guided-preview">
                        <MagazinePreview
                          issue={issueMark}
                          page={page}
                          assets={assetsRecord}
                          assetVariant="thumb"
                          imageDecoding="async"
                          imageLoading="lazy"
                          frameRadius={frameRadius}
                          pageNumber={index + 1}
                        />
                      </div>
                      <figcaption>
                        <span>{String(index + 1).padStart(2, '0')}</span>
                        <strong>{t(getTemplateLabel(page.template, page.customTemplate))}</strong>
                        {page.section ? <small>{page.section}</small> : null}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              ) : (
                <div className="ai-library-empty">
                  <strong>{t('Pick a layout to add the first page.')}</strong>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      <footer className="guided-screen__footer">
        <div className="guided-screen__footer-note">
          {error ? <p className="ai-dialog__error">{error}</p> : null}
          {!error && notice ? <p className="panel-note">{notice}</p> : null}
          {!error && !notice && step === 'photos' && unplacedIds.length && pageCount ? (
            <p className="panel-note">
              {t('%s photos are still unused. You can keep matching, or continue without them.').replace('%s', String(unplacedIds.length))}
            </p>
          ) : null}
          {!error && !notice && step === 'photos' && !pageCount ? (
            <p className="panel-note">{t('Pick a layout to add the first page.')}</p>
          ) : null}
          {!error && !notice && pendingImports > 0 ? (
            <p className="panel-note">
              {t('Photos are still importing in the background. You can keep working; they will join the library when ready.')}
            </p>
          ) : null}
        </div>
        <div className="ai-dialog__footer-actions">
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={!canGoBack}
            onClick={() => goTo(GUIDED_STEPS[stepIndex - 1])}
          >
            {t('Back')}
          </button>
          {step === 'copy' ? (
            <button type="button" className="button button--primary button--small" disabled={!copyPages?.length} onClick={finish}>
              {t('Finish and edit')}
            </button>
          ) : (
            <button
              type="button"
              className="button button--primary button--small"
              disabled={!canContinue}
              onClick={() => goTo(GUIDED_STEPS[stepIndex + 1] ?? step)}
            >
              {t('Continue')}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
