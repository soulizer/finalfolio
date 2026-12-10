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
import { getPageSlotOrder, getTemplateLabel, remapPageToTemplate } from '../../../editor/demoData';
import { assetCacheKey, readCachedProfile, readCachedThumbnail } from '../../../editor/aiCache';
import { createThumbnail, loadImageElement } from '../../../editor/thumbnails';
import {
  PAGE_BODY_LIMIT,
  PAGE_CAPTION_LIMIT,
  PAGE_DECK_LIMIT,
  PAGE_KICKER_LIMIT,
  PAGE_TITLE_LIMIT,
} from '../../../editor/limits';
import { LayoutThumbnail, pageFrameBoxes } from '../../../components/LayoutThumbnail';
import { parseUrlLines, type UrlImportResult } from '../../../editor/urlImport';
import { PhotoThumb } from '../../../ui/PhotoThumb';
import { MarqueeGrid } from '../../../ui/MarqueeGrid';
import { CloseIconButton } from '../../../ui/CloseIconButton';
import { useModalFocus } from '../../../ui/useModalFocus';
import { countLabel, useT } from '../../../i18n';
import {
  GUIDED_STEPS,
  buildGuidedPages,
  chunkAssets,
  coverTemplateFor,
  copyFieldsForTemplate,
  mergeGuidedCopyPages,
  recommendTemplates,
  suggestCombinations,
  templateSlotCount,
  templatesForSizes,
  templatesForSlotCount,
  photoOrientation,
  rankTemplatesForPhotos,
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
  theme: PageThemeId;
  createPageId: () => string;
  onApply: (pages: PageData[], usedAssets: Asset[]) => void;
  onClose: () => void;
  onUseTemplates: () => void;
};

const STEP_LABELS: Record<GuidedStep, string> = {
  photos: 'Photos & layout',
  copy: 'Copy',
};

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
  theme,
  createPageId,
  onApply,
  onClose,
  onUseTemplates,
}: GuidedStudioProps) {
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoDialogRef = useRef<HTMLDivElement | null>(null);

  const [step, setStep] = useState<GuidedStep>('photos');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [coverIds, setCoverIds] = useState<string[]>([]);
  const [coverTemplateOverride, setCoverTemplateOverride] = useState<TemplateId | null>(null);
  const [arrangedPages, setArrangedPages] = useState<GuidedPageSpec[]>([]);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingPhotosId, setEditingPhotosId] = useState<string | null>(null);
  const [draggedPageId, setDraggedPageId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  const [photoDraft, setPhotoDraft] = useState<string[]>([]);
  const [photoOrientationFilter, setPhotoOrientationFilter] = useState<'all' | 'landscape' | 'portrait' | 'square'>('all');
  const [copyPages, setCopyPages] = useState<PageData[] | null>(null);
  const [copyStatus, setCopyStatus] = useState<Record<string, 'ai' | 'edited'>>({});
  const [copyEditingTemplateId, setCopyEditingTemplateId] = useState<string | null>(null);
  const [copyEditingPhotosId, setCopyEditingPhotosId] = useState<string | null>(null);
  useModalFocus(photoDialogRef, { active: Boolean(editingPhotosId || copyEditingPhotosId) });
  const [copyPhotoDraft, setCopyPhotoDraft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyTargetCount, setCopyTargetCount] = useState(0);
  const copyAbortRef = useRef<AbortController | null>(null);
  const [copyElapsed, setCopyElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importingIds, setImportingIds] = useState<Set<string>>(new Set());
  const [remoteSelected, setRemoteSelected] = useState<Set<string>>(new Set());
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState('');
  // Photos created inside the studio that the editor's library merge may not
  // have picked up yet. They render and apply immediately either way.
  const [extraAssets, setExtraAssets] = useState<Asset[]>([]);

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
    const used = new Set<string>(coverIds);
    arrangedPages.forEach((page) => page.assetIds.forEach((id) => used.add(id)));
    return used;
  }, [arrangedPages, coverIds]);

  // Selected photos are staged for the next layout. Used photos stay in the
  // library with a veil and can be selected again, so reuse is intentional.
  const unplacedIds = useMemo(
    () => Array.from(assetsById.keys()).filter((id) => !usedIds.has(id)),
    [assetsById, usedIds],
  );
  const pickedCount = selectedIds.length;
  const pickedOrientations = useMemo(
    () => selectedIds.map((id) => photoOrientation(assetsById.get(id))),
    [assetsById, selectedIds],
  );
  const recommendations = useMemo(
    () => rankTemplatesForPhotos(recommendTemplates(pickedCount), pickedOrientations),
    [pickedCount, pickedOrientations],
  );
  const combinations = useMemo(() => (pickedCount > 4 ? suggestCombinations(pickedCount) : []), [pickedCount]);

  const plan = useMemo(
    () => ({
      cover:
        coverIds.length > 0
          ? { template: coverTemplateOverride ?? coverTemplateFor(coverIds.length) ?? 'cover', assetIds: coverIds }
          : null,
      pages: arrangedPages,
    }),
    [arrangedPages, coverIds],
  );

  const pageCount = (coverIds.length ? 1 : 0) + arrangedPages.length;
  const usedCount = usedIds.size;
  const pendingImports = importingIds.size;

  const stepIndex = GUIDED_STEPS.indexOf(step);
  const canGoBack = stepIndex > 0 && !busy;
  const canLeave = !busy && !copyBusy;
  const canContinue =
    !busy &&
    pendingImports === 0 &&
    (step === 'photos' ? pageCount > 0 : Boolean(copyPages?.length));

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
      return next;
    });
  }, []);

  const importRemote = useCallback(
    async (photo: UnalbumPhoto) => {
      if (importingIds.has(photo.id)) {
        return;
      }
      setError(null);
      setRemoteSelected((current) => new Set(current).add(photo.id));
      setImportingIds((current) => new Set(current).add(photo.id));
      try {
        const imported = await onImportUnalbumPhoto(photo);
        if (!imported) {
          setError(t('Unable to import this photo from UnAlbum.'));
          return;
        }
        rememberAssets([imported]);
        setSelectedIds((current) => (current.includes(imported.id) ? current : [...current, imported.id]));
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
      // silently delete the photo from the cover or an arranged page.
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

  function toggleCover(assetId: string) {
    const adding = !coverIds.includes(assetId);
    setCoverIds((current) => {
      const next = current.includes(assetId)
        ? current.filter((id) => id !== assetId)
        : current.length >= 2
          ? [current[0], assetId]
          : [...current, assetId];
      if (coverTemplateOverride && templateSlotCount(coverTemplateOverride) !== next.length) {
        setCoverTemplateOverride(null);
      }
      return next;
    });
    if (adding) {
      // The cover is a placement; take it out of the staging selection so the
      // same photo is not accidentally added to a page as well.
      setSelectedIds((current) => current.filter((id) => id !== assetId));
    }
  }

  function setCoverTemplate(template: TemplateId) {
    setCoverTemplateOverride(template);
  }

  const coverTemplate = coverTemplateOverride ?? coverTemplateFor(coverIds.length) ?? 'cover';

  function matchTemplate(template: TemplateId) {
    const size = templateSlotCount(template);
    const photos = selectedIds.slice(0, size);
    if (!photos.length) {
      return;
    }
    setArrangedPages((current) => [...current, { id: makePageId(), template, assetIds: photos }]);
    setSelectedIds((current) => current.filter((id) => !photos.includes(id)));
    setError(null);
  }

  function matchSizes(sizes: number[]) {
    if (!selectedIds.length) {
      return;
    }
    const templates = templatesForSizes(sizes);
    const chunks = chunkAssets(selectedIds, sizes);
    const pages = templates
      .map((template, index) => ({
        template,
        assetIds: chunks[index] ?? [],
      }))
      .filter((page) => page.assetIds.length > 0);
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

  function removeArrangedPage(pageId: string) {
    setArrangedPages((current) => current.filter((page) => page.id !== pageId));
    setEditingTemplateId((current) => (current === pageId ? null : current));
    setEditingPhotosId((current) => (current === pageId ? null : current));
  }

  function autoArrange() {
    if (!unplacedIds.length) {
      setNotice(t('Every photo is already placed.'));
      return;
    }
    const [sizes] = suggestCombinations(unplacedIds.length);
    if (!sizes) {
      return;
    }
    const templates = templatesForSizes(sizes);
    const chunks = chunkAssets(unplacedIds, sizes);
    const pages = templates
      .map((template, index) => ({
        template,
        assetIds: chunks[index] ?? [],
      }))
      .filter((page) => page.assetIds.length > 0);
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

  /** Drop reorders the shelf: the dragged page lands before/after the target. */
  function dropArrangedPage(draggedId: string, targetId: string, after: boolean) {
    if (draggedId === targetId) {
      return;
    }
    setArrangedPages((current) => {
      const dragged = current.find((page) => page.id === draggedId);
      if (!dragged) {
        return current;
      }
      const rest = current.filter((page) => page.id !== draggedId);
      const targetIndex = rest.findIndex((page) => page.id === targetId);
      if (targetIndex < 0) {
        return current;
      }
      rest.splice(targetIndex + (after ? 1 : 0), 0, dragged);
      const changed = rest.some((page, index) => page.id !== current[index]?.id);
      return changed ? rest : current;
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
    if (pageId === 'cover') {
      // The cover keeps its photos; only the opener layout changes.
      setCoverTemplate(template);
      setEditingTemplateId(null);
      return;
    }
    setArrangedPages((current) =>
      current.map((page) => (page.id === pageId ? { ...page, template } : page)),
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
    const slotCount =
      pageId === 'cover'
        ? coverIds.length
        : templateSlotCount(arrangedPages.find((page) => page.id === pageId)?.template ?? 'cover');
    if (!photoDraft.length || photoDraft.length !== slotCount) {
      return;
    }
    if (pageId === 'cover') {
      setCoverIds(photoDraft);
    } else {
      setArrangedPages((current) =>
        current.map((page) => (page.id === pageId ? { ...page, assetIds: photoDraft } : page)),
      );
    }
    setEditingPhotosId(null);
    setPhotoDraft([]);
  }

  function updateCopy(pageId: string, field: PageCopyField, value: string) {
    setCopyStatus((current) => ({ ...current, [pageId]: 'edited' }));
    setCopyPages((current) =>
      (current ?? []).map((page) =>
        page.id === pageId ? { ...page, [field]: value.slice(0, COPY_FIELD_LIMITS[field]) } : page,
      ),
    );
  }

  /**
   * Gives the copy model something real to look at: the cached AI profile from
   * background pre-analysis, the imported tags, or the photo itself. Sending
   * only an empty label is what produced copy about the layout.
   */
  async function buildPhotoContext(asset: Asset, allowImage: boolean) {
    const key = assetCacheKey(asset);
    const profile = await readCachedProfile(key);
    const description = (asset.analysis?.description ?? '').trim() || profile?.description?.trim() || '';
    const tags = asset.analysis?.tags?.length ? asset.analysis.tags : (profile?.tags ?? []);
    // A written profile is already grounded in the pixels. Sending the image
    // again makes the copy request a vision request and multiplies its latency;
    // only fall back to pixels when there is no description at all.
    let dataUrl = '';

    if (!description && allowImage) {
      const cachedThumbnail = await readCachedThumbnail(key);
      dataUrl = cachedThumbnail?.thumbnail ?? '';
      if (!dataUrl) {
        try {
          const source = getAssetSource(asset, 'thumb') || getAssetSource(asset, 'preview') || asset.src;
          if (source) {
            const image = await loadImageElement(source, /^https?:\/\//i.test(source));
            dataUrl = createThumbnail(image).thumbnail;
          }
        } catch {
          // A tainted canvas or a slow image only costs the visual fallback.
          dataUrl = '';
        }
      }
    }

    return {
      name: asset.name,
      description,
      tags,
      ...(dataUrl ? { dataUrl } : {}),
    };
  }

  /** Filled frames of a page in the template's canonical slot order. */
  function pagePhotoSlots(page: PageData): Array<{ slot: string; id: string }> {
    return getPageSlotOrder(page)
      .map((slot) => ({ slot, id: page.slots[slot] }))
      .filter((entry): entry is { slot: string; id: string } => typeof entry.id === 'string' && Boolean(entry.id));
  }

  async function buildCopyRequest(target: PageData[]): Promise<PageCopyRequestPage[]> {
    // At most one lead photo per page, and at most six images overall. Copy
    // grounded in analysis profiles is sent as text and answers much faster.
    const leadImagePages = new Set<string>();
    let imageBudget = 6;
    for (const page of target) {
      const lead = pagePhotoSlots(page)[0];
      if (lead && imageBudget > 0) {
        leadImagePages.add(page.id);
        imageBudget -= 1;
      }
    }

    return Promise.all(
      target.map(async (page) => {
        const fields = copyFieldsForTemplate(page.template);
        const placed = pagePhotoSlots(page);
        const photos = (
          await Promise.all(
            placed.map(async ({ slot, id }, index) => {
              const asset = assetsById.get(id);
              if (!asset) {
                return null;
              }
              const context = await buildPhotoContext(asset, index === 0 && leadImagePages.has(page.id));
              return context ? { ...context, slot } : null;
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
    const source = copyPages ?? [];
    const target = targetIds ? source.filter((page) => targetIds.includes(page.id)) : source;
    if (!target.length) {
      return;
    }
    setCopyBusy(true);
    setCopyTargetCount(target.length);
    setError(null);
    const controller = new AbortController();
    copyAbortRef.current = controller;
    try {
      // Placeholder copy describes the editing workflow, not the folio.
      const briefParts = [
        projectTitle.trim() === t('Untitled Project') ? '' : projectTitle.trim(),
        projectSubtitle.trim() ===
        t('Upload photographs, shape the sequence page by page, then print only the finished magazine pages.')
          ? ''
          : projectSubtitle.trim(),
      ].filter(Boolean);
      const result = await generatePageCopy(briefParts.join(' · '), await buildCopyRequest(target), controller.signal);
      applyCopyResult(result.pages, target, source);
      setCopyStatus((current) => {
        const next = { ...current };
        target.forEach((page) => {
          next[page.id] = 'ai';
        });
        return next;
      });
      setNotice(t('Copy generated for %s pages.').replace('%s', String(target.length)));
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
      setCopyBusy(false);
    }
  }

  function cancelCopy() {
    copyAbortRef.current?.abort();
  }

  function applyCopyResult(result: PageCopyResult, target: PageData[], source: PageData[]) {
    const byId = new Map(target.map((page, index) => [page.id, result[index] ?? {}]));
    setCopyPages(
      source.map((page) => {
        const patch = byId.get(page.id);
        if (!patch) {
          return page;
        }
        const next = { ...page };
        (Object.keys(patch) as PageCopyField[]).forEach((field) => {
          const value = (patch[field] ?? '').trim();
          if (value) {
            next[field] = value;
          }
        });
        return next;
      }),
    );
  }

  function startEditPhotos(targetId: string, currentIds: string[]) {
    setEditingTemplateId(null);
    setPhotoDraft(currentIds);
    setEditingPhotosId((current) => (current === targetId ? null : targetId));
  }

  function startEditTemplate(targetId: string) {
    setEditingPhotosId(null);
    setEditingTemplateId((current) => (current === targetId ? null : targetId));
  }

  function removeCover() {
    setCoverIds([]);
    setCoverTemplateOverride(null);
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
    const template =
      targetId === 'cover'
        ? coverTemplate
        : arrangedPages.find((page) => page.id === targetId)?.template ?? 'cover';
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
      <div className="guided-inline-picker">
        <div className="guided-inline-picker__templates">
          {templatesForSlotCount(slotCount).map((template) => (
            <button
              key={template}
              type="button"
              className={`guided-inline-template${template === current ? ' is-active' : ''}`}
              onClick={() => applyTemplateToPage(targetId, template)}
            >
              <LayoutThumbnail templateId={template} />
              <span>{t(getTemplateLabel(template))}</span>
            </button>
          ))}
        </div>
      </div>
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

  function changeCopyTemplate(pageId: string, template: TemplateId) {
    setCopyPages((current) =>
      (current ?? []).map((page) => (page.id === pageId ? remapPageToTemplate(page, template) : page)),
    );
    setCopyStatus((current) => ({ ...current, [pageId]: 'edited' }));
    setCopyEditingTemplateId(null);
  }

  function applyCopyPhotos(pageId: string) {
    const page = (copyPages ?? []).find((entry) => entry.id === pageId);
    if (!page) {
      return;
    }
    const slots = getPageSlotOrder(page);
    if (copyPhotoDraft.length !== slots.length) {
      return;
    }
    setCopyPages((current) =>
      (current ?? []).map((entry) =>
        entry.id === pageId
          ? {
              ...entry,
              slots: Object.fromEntries(slots.map((slot, index) => [slot, copyPhotoDraft[index] ?? null])),
            }
          : entry,
      ),
    );
    setCopyStatus((current) => ({ ...current, [pageId]: 'edited' }));
    setCopyEditingPhotosId(null);
    setCopyPhotoDraft([]);
  }

  function renderCopyTemplatePicker(page: PageData) {
    const slotCount = getPageSlotOrder(page).length;
    return (
      <div className="guided-inline-picker">
        <div className="guided-inline-picker__templates">
          {templatesForSlotCount(slotCount).map((template) => (
            <button
              key={template}
              type="button"
              className={`guided-inline-template${template === page.template ? ' is-active' : ''}`}
              onClick={() => changeCopyTemplate(page.id, template)}
            >
              <LayoutThumbnail templateId={template} />
              <span>{t(getTemplateLabel(template))}</span>
            </button>
          ))}
        </div>
      </div>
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
    if (!editingPhotosId && !copyEditingPhotosId) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setEditingPhotosId(null);
        setPhotoDraft([]);
        setCopyEditingPhotosId(null);
        setCopyPhotoDraft([]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editingPhotosId, copyEditingPhotosId]);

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
      setCopyPages((current) => mergeGuidedCopyPages(current, plan, { createPageId, theme }));
      setCopyEditingTemplateId(null);
      setCopyEditingPhotosId(null);
      setCopyPhotoDraft([]);
    }
    setError(null);
    setNotice(null);
    setStep(next);
  }

  function resetStudio() {
    setStep('photos');
    setSelectedIds([]);
    setCoverIds([]);
    setCoverTemplateOverride(null);
    setArrangedPages([]);
    setEditingTemplateId(null);
    setEditingPhotosId(null);
    setPhotoDraft([]);
    setCopyPages(null);
    setError(null);
    setNotice(null);
  }

  function finish() {
    const finalPages = copyPages ?? buildGuidedPages(plan, { createPageId, theme });
    if (!finalPages.length) {
      setError(t('Place at least one page before finishing.'));
      return;
    }
    const usedIdsInPages = new Set(
      finalPages.flatMap((page) =>
        Object.values(page.slots).filter((id): id is string => typeof id === 'string'),
      ),
    );
    const usedAssets = Array.from(assetsById.values()).filter((asset) => usedIdsInPages.has(asset.id));
    onApply(finalPages, usedAssets);
  }

  if (!open) {
    return null;
  }

  const stepCounts: Record<GuidedStep, number> = {
    photos: pageCount,
    copy: copyPages?.length ?? 0,
  };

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
              disabled={!canLeave || index > stepIndex}
              onClick={() => (index < stepIndex ? setStep(entry) : undefined)}
            >
              <span className="guided-step__index">{index + 1}</span>
              <span className="guided-step__label">{t(STEP_LABELS[entry])}</span>
              {stepCounts[entry] ? <span className="guided-step__count">{stepCounts[entry]}</span> : null}
            </button>
          ))}
        </div>
        <div className="guided-screen__actions">
          <button type="button" className="button button--ghost button--small" disabled={!canLeave} onClick={onUseTemplates}>
            {t('Start from a template')}
          </button>
          <button type="button" className="button button--ghost button--small" disabled={!canLeave} onClick={onClose}>
            {t('Exit')}
          </button>
        </div>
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
                      {t('Pick photos here and the layouts update as you go. Click again to clear a selection, Shift to select a range. Used photos stay selectable — the veil only marks them as placed.')}
                    </p>
                    {renderOrientationFilter()}
                  </div>
                  <div className="guided-pool__actions">
                    <span className="panel-tag">{countLabel(selectedIds.length, '1 selected', '%s selected')}</span>
                    <button
                      type="button"
                      className="button button--ghost button--micro"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={busy}
                    >
                      {busy ? t('Uploading…') : t('Upload')}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--micro"
                      onClick={() => setUrlOpen((current) => !current)}
                    >
                      {t('Import from URL')}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--micro"
                      disabled={!selectedIds.length}
                      onClick={() => setSelectedIds([])}
                    >
                      {t('Clear')}
                    </button>
                  </div>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                  multiple
                  hidden
                  aria-label={t('Upload photo')}
                  onChange={(event) => {
                    const input = event.currentTarget;
                    const files = Array.from(input.files ?? []);
                    input.value = '';
                    void handleUpload(files);
                  }}
                />

                {urlOpen ? (
                  <div className="guided-url-row">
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
                  </div>
                ) : null}

                <p className="panel-note guided-cover-hint">
                  {coverIds.length
                    ? t('Cover set: %s').replace('%s', coverIds.map((id) => assetsById.get(id)?.name ?? '').join(' · '))
                    : t('Use “Set as cover” on one selected photo; if you skip it, the first photo opens the folio.')}
                </p>

                <div
                  className="guided-pool"
                  role="listbox"
                  aria-multiselectable="true"
                  aria-label={t('Photos to place')}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
                      event.preventDefault();
                      setSelectedIds(
                        filteredPoolItems
                          .filter((item) => !item.photo)
                          .map((item) => item.asset.id),
                      );
                    } else if (event.key === 'Escape') {
                      setSelectedIds([]);
                    }
                  }}
                >
                  {filteredPoolItems.length ? (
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
                      {filteredPoolItems.map((item) => {
                        const importing = Boolean(item.photo && importingIds.has(item.photo.id));
                        const selected = item.photo
                          ? remoteSelected.has(item.photo.id) || selectedSet.has(item.asset.id)
                          : selectedSet.has(item.asset.id);
                        const isCover = coverIds.includes(item.asset.id);
                        return (
                          <div key={item.key} className="guided-photo-cell" data-marquee-id={item.photo ? '' : `asset:${item.asset.id}`}>
                            <PhotoTile
                              asset={item.asset}
                              selected={selected}
                              used={usedIds.has(item.asset.id)}
                              disabled={importing}
                              onToggle={() => togglePoolItem(item)}
                            />
                            {item.photo ? null : selected || isCover ? (
                              <button
                                type="button"
                                className={`guided-cover-toggle${isCover ? ' is-on' : ''}`}
                                aria-pressed={isCover}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleCover(item.asset.id);
                                }}
                              >
                                {isCover ? t('Cover') : t('Set as cover')}
                              </button>
                            ) : null}
                            {importing ? (
                              <span className="ai-library-item__importing" role="status">
                                <span className="ai-library-item__spinner" aria-hidden="true" />
                                {t('Importing…')}
                              </span>
                            ) : null}
                          </div>
                        );
                      })}
                    </MarqueeGrid>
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

                  {/* Inside the scroller: the action belongs to the list it
                      extends, so it scrolls with the photos instead of
                      floating below the panel. */}
                  {unalbumHasMore ? (
                    <button
                      type="button"
                      className="button button--ghost button--small ai-library-more guided-pool__more"
                      disabled={unalbumLoading}
                      onClick={() => void onLoadMoreUnalbum()}
                    >
                      {unalbumLoading ? t('Loading…') : t('Load more UnAlbum photos')}
                    </button>
                  ) : null}
                </div>
              </section>

              <section className="guided-recommend">
                <div className="guided-section-heading">
                  <div>
                    <h2>{t('Recommended layouts')}</h2>
                    <p className="panel-note">
                      {pickedCount
                        ? t('Containers that hold %s').replace('%s', countLabel(pickedCount, '1 photo', '%s photos'))
                        : unplacedIds.length
                          ? t('Select photos above to see the layouts that fit them.')
                          : t('All photos are placed. Click a used photo to reuse it.')}
                    </p>
                  </div>
                  <div className="guided-inline-actions">
                    <button type="button" className="button button--ghost button--small" disabled={!unplacedIds.length} onClick={autoArrange}>
                      {t('Arrange the rest')}
                    </button>
                  </div>
                </div>

                <div className="guided-recommend__scroll">
                  <div className="guided-template-grid">
                    {pickedCount > 4
                      ? combinations.map((sizes) => {
                          const combo = templatesForSizes(sizes);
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
                {coverIds.length ? (
                  <article className="guided-result-card is-cover">
                    <header className="guided-result-card__head">
                      <span className="guided-result-card__index">01</span>
                      <strong>{t('Cover')}</strong>
                      <span className="guided-result-card__meta">
                        {countLabel(coverIds.length, '1 photo', '%s photos')}
                      </span>
                      <button
                        type="button"
                        className="button button--ghost button--icon guided-icon-button"
                        aria-label={t('Remove cover')}
                        title={t('Remove cover')}
                        onClick={removeCover}
                      >
                        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                        </svg>
                      </button>
                    </header>
                    <div className="guided-result-card__media">
                      <span className="guided-result-card__layout">
                        <LayoutThumbnail templateId={coverTemplate} />
                      </span>
                      <span className="guided-result-card__photos">
                        {coverIds.map((id) => (
                          <ResultPhoto key={id} asset={assetsById.get(id)} />
                        ))}
                      </span>
                    </div>
                    <div className="guided-result-card__actions">
                      <button
                        type="button"
                        aria-pressed={editingPhotosId === 'cover'}
                        className={`button button--ghost button--micro${editingPhotosId === 'cover' ? ' is-active' : ''}`}
                        onClick={() => startEditPhotos('cover', coverIds)}
                      >
                        {t('Swap photos')}
                      </button>
                      <button
                        type="button"
                        aria-pressed={editingTemplateId === 'cover'}
                        className={`button button--ghost button--micro${editingTemplateId === 'cover' ? ' is-active' : ''}`}
                        onClick={() => startEditTemplate('cover')}
                      >
                        {t('Swap template')}
                      </button>
                    </div>
                    {editingPhotosId === 'cover' ? renderPhotoPicker('cover', coverIds.length) : null}
                    {editingTemplateId === 'cover' ? renderTemplatePicker('cover', coverIds.length, coverTemplate) : null}
                  </article>
                ) : null}

                {arrangedPages.map((page, index) => {
                  const pageId = page.id ?? `page-${index}`;
                  const dropState =
                    dropTarget?.id === pageId
                      ? dropTarget.after
                        ? ' is-drop-after'
                        : ' is-drop-before'
                      : '';
                  return (
                    <article
                      className={`guided-result-card${draggedPageId === pageId ? ' is-dragging' : ''}${dropState}`}
                      key={pageId}
                      onDragOver={(event) => {
                        if (!draggedPageId) {
                          return;
                        }
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        const after = event.clientY > rect.top + rect.height / 2;
                        if (dropTarget?.id !== pageId || dropTarget.after !== after) {
                          setDropTarget({ id: pageId, after });
                        }
                      }}
                      onDragLeave={() => {
                        setDropTarget((current) => (current?.id === pageId ? null : current));
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        const fromId = draggedPageId || event.dataTransfer.getData('text/plain');
                        if (fromId && fromId !== pageId) {
                          dropArrangedPage(fromId, pageId, dropTarget?.after ?? false);
                        }
                        setDraggedPageId(null);
                        setDropTarget(null);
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
                          onDragEnd={() => {
                            setDraggedPageId(null);
                            setDropTarget(null);
                          }}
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
                          {String(index + (coverIds.length ? 2 : 1)).padStart(2, '0')}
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

                {!arrangedPages.length && !coverIds.length ? (
                  <div className="guided-empty-hint">
                    <strong>{t('How it works')}</strong>
                    <ol>
                      <li>{t('Select photos in the window on the left.')}</li>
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
                <h2>{t('Write the copy')}</h2>
                <p className="panel-note">{t('The layout is set. Fill the text, or let AI write a first draft from the photos.')}</p>
                {copyBusy ? (
                  <p className="panel-note guided-copy-progress" role="status">
                    {(copyTargetCount === 1
                      ? t('Writing 1 page… %ss')
                      : t('Writing %s pages… %ss').replace('%s', String(copyTargetCount))
                    ).replace('%s', String(copyElapsed))}
                  </p>
                ) : null}
              </div>
              <div className="guided-section-heading__actions">
                {copyBusy ? (
                  <button type="button" className="button button--ghost button--small" onClick={cancelCopy}>
                    {t('Cancel')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button button--primary button--small"
                  disabled={copyBusy || !copyPages?.length}
                  onClick={() => void writeCopy()}
                >
                  {copyBusy ? t('Writing…') : t('Write with AI')}
                </button>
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
                  const photoIds = Object.values(page.slots).filter(
                    (id): id is string => typeof id === 'string',
                  );
                  return (
                    <article className={`guided-text-card is-${status}`} key={page.id}>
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
                          className="button button--ghost button--micro"
                          disabled={copyBusy}
                          onClick={() => void writeCopy([page.id])}
                          title={t('Regenerate this page copy')}
                        >
                          {t('Regenerate copy')}
                        </button>
                      </div>
                      {copyEditingTemplateId === page.id ? renderCopyTemplatePicker(page) : null}
                      {copyEditingPhotosId === page.id ? renderCopyPhotoPicker(page) : null}
                      <div className="guided-text-card__fields">
                        {fields.map((field) => (
                          <label className="guided-field" key={field}>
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
          </div>
        ) : null}
      </div>

      <footer className="guided-screen__footer">
        <div className="guided-screen__footer-note">
          {error ? <p className="ai-dialog__error">{error}</p> : null}
          {!error && notice ? <p className="panel-note">{notice}</p> : null}
          {!error && !notice && step === 'photos' && unplacedIds.length && pageCount ? (
            <p className="panel-note">
              {t('%s photos are still unused. You can keep matching, or continue without them.').replace('%s', String(unplacedIds.length))}
            </p>
          ) : null}
        </div>
        <div className="ai-dialog__footer-actions">
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={!canGoBack}
            onClick={() => setStep(GUIDED_STEPS[stepIndex - 1])}
          >
            {t('Back')}
          </button>
          {step === 'copy' ? (
            <button type="button" className="button button--primary button--small" disabled={copyBusy || !copyPages?.length} onClick={finish}>
              {t('Finish and edit')}
            </button>
          ) : (
            <button
              type="button"
              className="button button--primary button--small"
              disabled={!canContinue}
              onClick={() => goTo(GUIDED_STEPS[stepIndex + 1] ?? step)}
            >
              {pendingImports > 0 ? t('Importing…') : t('Continue')}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
