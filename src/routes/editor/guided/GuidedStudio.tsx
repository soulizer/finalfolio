import { useCallback, useMemo, useRef, useState } from 'react';
import type { Asset, PageData, PageThemeId, TemplateId } from '../../../editor/types';
import type { UnalbumPhoto } from '../../../editor/api';
import {
  generatePageCopy,
  type PageCopyField,
  type PageCopyRequestPage,
  type PageCopyResult,
} from '../../../editor/api';
import { getAssetSource } from '../../../editor/assetResources';
import {
  getTemplateLabel,
  templateUsesBody,
  templateUsesDeck,
  templateUsesKicker,
} from '../../../editor/demoData';
import {
  PAGE_BODY_LIMIT,
  PAGE_CAPTION_LIMIT,
  PAGE_DECK_LIMIT,
  PAGE_KICKER_LIMIT,
  PAGE_TITLE_LIMIT,
} from '../../../editor/limits';
import { LayoutThumbnail } from '../../../components/LayoutThumbnail';
import { PhotoThumb } from '../../../ui/PhotoThumb';
import { MarqueeGrid } from '../../../ui/MarqueeGrid';
import { useModalFocus } from '../../../ui/useModalFocus';
import { countLabel, useT } from '../../../i18n';
import {
  GUIDED_STEPS,
  buildGuidedPages,
  chunkAssets,
  coverTemplateFor,
  copyFieldsForTemplate,
  endingTemplate,
  recommendTemplates,
  suggestCombinations,
  templateSlotCount,
  templatesForSizes,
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
  onImportUrl: (url: string) => Promise<Asset>;
  projectTitle: string;
  projectSubtitle: string;
  theme: PageThemeId;
  createPageId: () => string;
  onApply: (pages: PageData[], usedAssets: Asset[]) => void;
  onClose: () => void;
  onUseTemplates: () => void;
};

const STEP_LABELS: Record<GuidedStep, string> = {
  photos: 'Photos',
  cover: 'Cover',
  arrange: 'Layout',
  text: 'Copy',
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

type PhotoTileProps = {
  asset: Asset;
  selected: boolean;
  onToggle: () => void;
  badge?: string;
  disabled?: boolean;
};

function PhotoTile({ asset, selected, onToggle, badge, disabled }: PhotoTileProps) {
  return (
    <button
      type="button"
      className={`ai-library-item${selected ? ' is-selected' : ''}`}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
    >
      <PhotoThumb fill src={getAssetSource(asset, 'thumb')} alt={asset.name} placeholder={asset.placeholder} />
      <span className="ai-library-item__name">{asset.name}</span>
      {selected ? (
        <span className="ai-library-item__check" aria-hidden="true">
          {badge ?? '✓'}
        </span>
      ) : null}
    </button>
  );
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
  onImportUrl,
  projectTitle,
  projectSubtitle,
  theme,
  createPageId,
  onApply,
  onClose,
  onUseTemplates,
}: GuidedStudioProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  useModalFocus(dialogRef, { active: open });

  const [step, setStep] = useState<GuidedStep>('photos');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [coverIds, setCoverIds] = useState<string[]>([]);
  const [endingId, setEndingId] = useState<string | null>(null);
  const [pages, setPages] = useState<GuidedPageSpec[]>([]);
  const [trayIds, setTrayIds] = useState<string[]>([]);
  const [section, setSection] = useState('');
  const [copyPages, setCopyPages] = useState<PageData[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Photos created inside the studio that the editor's library merge may not
  // have picked up yet. They render and apply immediately either way.
  const [extraAssets, setExtraAssets] = useState<Asset[]>([]);
  const [copyBusy, setCopyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importingIds, setImportingIds] = useState<Set<string>>(new Set());
  const [remoteSelected, setRemoteSelected] = useState<Set<string>>(new Set());
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState('');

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
  const coverSet = useMemo(() => new Set(coverIds), [coverIds]);
  const selectedAssets = useMemo(
    () => selectedIds.map((id) => assetsById.get(id)).filter((asset): asset is Asset => Boolean(asset)),
    [assetsById, selectedIds],
  );

  const placedIds = useMemo(() => {
    const placed = new Set<string>(coverIds);
    if (endingId) {
      placed.add(endingId);
    }
    pages.forEach((page) => page.assetIds.forEach((id) => placed.add(id)));
    return placed;
  }, [coverIds, endingId, pages]);

  const unplacedIds = useMemo(
    () => selectedIds.filter((id) => !placedIds.has(id) && assetsById.has(id)),
    [assetsById, placedIds, selectedIds],
  );
  const unplacedSet = useMemo(() => new Set(unplacedIds), [unplacedIds]);
  const effectiveTray = useMemo(() => trayIds.filter((id) => unplacedSet.has(id)), [trayIds, unplacedSet]);

  const plan = useMemo(
    () => ({
      cover: coverIds.length ? { template: coverTemplateFor(coverIds.length) ?? 'cover', assetIds: coverIds, section: '' } : null,
      ending: endingId ? { template: endingTemplate(), assetIds: [endingId], section: '' } : null,
      pages,
    }),
    [coverIds, endingId, pages],
  );

  const placedCount = selectedIds.length - unplacedIds.length;
  const progress = selectedIds.length ? Math.round((placedCount / selectedIds.length) * 100) : 0;
  const pendingImports = importingIds.size;

  const stepIndex = GUIDED_STEPS.indexOf(step);
  const canGoBack = stepIndex > 0 && !busy;
  const canLeave = !busy && !copyBusy;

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
    [importingIds, onImportUnalbumPhoto, resetRemoteSelection, t],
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
      const selecting = !selectedSet.has(item.asset.id);
      setSelectedIds((current) =>
        selecting ? [...current, item.asset.id] : current.filter((id) => id !== item.asset.id),
      );
      if (!selecting) {
        // Removing a photo must also remove it from the cover, the ending and
        // any page it was already placed on.
        setCoverIds((current) => current.filter((id) => id !== item.asset.id));
        setEndingId((current) => (current === item.asset.id ? null : current));
        setPages((current) =>
          current
            .map((page) => ({ ...page, assetIds: page.assetIds.filter((id) => id !== item.asset.id) }))
            .filter((page) => page.assetIds.length > 0),
        );
        setTrayIds((current) => current.filter((id) => id !== item.asset.id));
      }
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
    [onUploadPhotos, t],
  );

  const handleUrlImport = useCallback(async () => {
    const url = urlValue.trim();
    if (!url || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const asset = await onImportUrl(url);
      rememberAssets([asset]);
      setSelectedIds((current) => (current.includes(asset.id) ? current : [...current, asset.id]));
      setUrlValue('');
      setUrlOpen(false);
    } catch (importFailure) {
      setError(importFailure instanceof Error ? importFailure.message : t('Unable to import this URL.'));
    } finally {
      setBusy(false);
    }
  }, [busy, onImportUrl, t, urlValue]);

  function goTo(next: GuidedStep) {
    if (next === 'cover' && !coverIds.length && selectedIds.length) {
      setCoverIds([selectedIds[0]]);
    }
    if (next === 'arrange') {
      setTrayIds((current) => current.filter((id) => !placedIds.has(id)));
    }
    if (next === 'text') {
      setCopyPages(buildGuidedPages(plan, { createPageId, theme }));
    }
    setError(null);
    setStep(next);
  }

  function toggleCover(assetId: string) {
    setCoverIds((current) => {
      if (current.includes(assetId)) {
        return current.filter((id) => id !== assetId);
      }
      if (current.length >= 2) {
        return [current[0], assetId];
      }
      return [...current, assetId];
    });
  }

  function toggleEnding(assetId: string) {
    setEndingId((current) => (current === assetId ? null : assetId));
  }

  function toggleTray(assetId: string) {
    setTrayIds((current) =>
      current.includes(assetId) ? current.filter((id) => id !== assetId) : [...current, assetId],
    );
  }

  function placeWithTemplate(templateId: TemplateId) {
    const size = templateSlotCount(templateId);
    const picked = effectiveTray.slice(0, size || 1);
    if (!picked.length) {
      setError(t('Pick photos to place on this page first.'));
      return;
    }
    setPages((current) => [
      ...current,
      { template: templateId, assetIds: picked, section: section.trim() || undefined },
    ]);
    setTrayIds((current) => current.filter((id) => !picked.includes(id)));
    setError(null);
  }

  function placeWithSizes(sizes: number[]) {
    const picked = effectiveTray.length ? effectiveTray : [];
    if (!picked.length) {
      setError(t('Pick photos to place on this page first.'));
      return;
    }
    const templates = templatesForSizes(sizes);
    const chunks = chunkAssets(picked, sizes);
    const nextPages = templates
      .map((template, index) => ({
        template,
        assetIds: chunks[index] ?? [],
        section: section.trim() || undefined,
      }))
      .filter((entry) => entry.assetIds.length);
    if (!nextPages.length) {
      return;
    }
    setPages((current) => [...current, ...nextPages]);
    const placedNow = new Set(nextPages.flatMap((entry) => entry.assetIds));
    setTrayIds((current) => current.filter((id) => !placedNow.has(id)));
    setError(null);
  }

  function autoArrange() {
    const targets = effectiveTray.length ? effectiveTray : unplacedIds;
    if (!targets.length) {
      setError(t('Every photo is already placed.'));
      return;
    }
    const [sizes] = suggestCombinations(targets.length);
    if (!sizes) {
      return;
    }
    const templates = templatesForSizes(sizes);
    const chunks = chunkAssets(targets, sizes);
    const nextPages = templates
      .map((template, index) => ({
        template,
        assetIds: chunks[index] ?? [],
        section: section.trim() || undefined,
      }))
      .filter((entry) => entry.assetIds.length);
    setPages((current) => [...current, ...nextPages]);
    setTrayIds([]);
    setError(null);
    setNotice(
      t('Arranged %s photos across %s pages.')
        .replace('%s', String(targets.length))
        .replace('%s', String(nextPages.length)),
    );
  }

  function removePage(index: number) {
    setPages((current) => current.filter((_, pageIndex) => pageIndex !== index));
  }

  function renameSection(next: string) {
    const previous = section;
    setSection(next);
    if (!previous.trim()) {
      return;
    }
    setPages((current) =>
      current.map((page) => (page.section === previous.trim() ? { ...page, section: next.trim() || undefined } : page)),
    );
  }

  function updateCopy(pageId: string, field: PageCopyField, value: string) {
    setCopyPages((current) =>
      (current ?? []).map((page) =>
        page.id === pageId ? { ...page, [field]: value.slice(0, COPY_FIELD_LIMITS[field]) } : page,
      ),
    );
  }

  function buildCopyRequest(target: PageData[]): PageCopyRequestPage[] {
    return target.map((page) => {
      const fields = copyFieldsForTemplate(page.template);
      const photoIds = Object.values(page.slots).filter((id): id is string => typeof id === 'string');
      return {
        label: page.title || getTemplateLabel(page.template),
        templateLabel: getTemplateLabel(page.template),
        slotCount: Math.max(1, photoIds.length),
        fields,
        photos: photoIds
          .map((id) => assetsById.get(id))
          .filter((asset): asset is Asset => Boolean(asset))
          .map((asset) => ({
            name: asset.name,
            description: asset.analysis?.description ?? '',
            tags: asset.analysis?.tags ?? [],
          })),
      };
    });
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
    setError(null);
    try {
      const brief = [projectTitle, projectSubtitle].filter(Boolean).join(' · ');
      const result = await generatePageCopy(brief, buildCopyRequest(target));
      applyCopyResult(result.pages, target, source);
      setNotice(t('Copy generated for %s pages.').replace('%s', String(target.length)));
    } catch (copyFailure) {
      setError(copyFailure instanceof Error ? copyFailure.message : t('Unable to write copy right now.'));
    } finally {
      setCopyBusy(false);
    }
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

  function finish() {
    const finalPages = copyPages ?? buildGuidedPages(plan, { createPageId, theme });
    if (!finalPages.length) {
      setError(t('Place at least one page before finishing.'));
      return;
    }
    const usedIds = new Set(
      finalPages.flatMap((page) =>
        Object.values(page.slots).filter((id): id is string => typeof id === 'string'),
      ),
    );
    const usedAssets = Array.from(assetsById.values()).filter((asset) => usedIds.has(asset.id));
    onApply(finalPages, usedAssets);
  }

  if (!open) {
    return null;
  }

  const recommended = recommendTemplates(effectiveTray.length);
  const combinations = effectiveTray.length ? suggestCombinations(effectiveTray.length) : [];

  return (
    <div
      className="ai-dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && canLeave) {
          onClose();
        }
      }}
    >
      <div className="ai-dialog guided-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="guided-title">
        <header className="ai-dialog__header">
          <div>
            <p className="eyebrow">{t('Guided folio')}</p>
            <h2 id="guided-title">{t('Build a folio from your photos')}</h2>
            <p className="panel-note">{t('Pick photos first, then lay them out page by page.')}</p>
          </div>
          <div className="guided-header-actions">
            <button type="button" className="button button--ghost button--small" disabled={!canLeave} onClick={onUseTemplates}>
              {t('Start from a template')}
            </button>
            <button type="button" className="button button--ghost button--small" disabled={!canLeave} onClick={onClose}>
              {t('Close')}
            </button>
          </div>
        </header>

        <div className="guided-steps">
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
                {t(STEP_LABELS[entry])}
              </button>
            ))}
          </div>
        </div>

        <div className="guided-body">
          {step === 'photos' ? (
            <div className="guided-column">
              <div className="guided-source-row">
                <div className="ai-photo-actions">
                  <span className="panel-tag">
                    {selectedIds.length} {t('selected')}
                  </span>
                  <button type="button" className="button button--ghost button--small" onClick={() => fileInputRef.current?.click()} disabled={busy}>
                    {busy ? t('Uploading…') : t('Upload from device')}
                  </button>
                  <button type="button" className="button button--ghost button--small" onClick={() => setUrlOpen((current) => !current)}>
                    {t('Import from URL')}
                  </button>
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
              </div>

              {urlOpen ? (
                <div className="guided-url-row">
                  <label className="field">
                    <span>{t('Image URL')}</span>
                    <input
                      value={urlValue}
                      onChange={(event) => setUrlValue(event.target.value)}
                      placeholder="https://example.com/photo.jpg"
                      disabled={busy}
                    />
                  </label>
                  <button type="button" className="button button--primary button--small" disabled={!urlValue.trim() || busy} onClick={() => void handleUrlImport()}>
                    {busy ? t('Importing…') : t('Import URL')}
                  </button>
                </div>
              ) : null}

              {poolItems.length ? (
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
                  {poolItems.map((item) => {
                    const importing = Boolean(item.photo && importingIds.has(item.photo.id));
                    const selected = item.photo ? remoteSelected.has(item.photo.id) || selectedSet.has(item.asset.id) : selectedSet.has(item.asset.id);
                    return (
                      <div key={item.key} className="guided-photo-cell" data-marquee-id={item.photo ? '' : `asset:${item.asset.id}`}>
                        <PhotoTile
                          asset={item.asset}
                          selected={selected}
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
                  })}
                </MarqueeGrid>
              ) : (
                <div className="ai-library-empty">
                  <strong>{t('No photos yet')}</strong>
                  <p className="panel-note">{t('Upload from this device, import a URL, or connect UnAlbum to start.')}</p>
                </div>
              )}

              {unalbumHasMore ? (
                <button
                  type="button"
                  className="button button--ghost button--small ai-library-more"
                  disabled={unalbumLoading}
                  onClick={() => void onLoadMoreUnalbum()}
                >
                  {unalbumLoading ? t('Loading…') : t('Load more UnAlbum photos')}
                </button>
              ) : null}
            </div>
          ) : null}

          {step === 'cover' ? (
            <div className="guided-column">
              <div className="guided-section-heading">
                <div>
                  <h3>{t('Choose the cover')}</h3>
                  <p className="panel-note">{t('One photo is enough; a second one turns the cover into a wide opener.')}</p>
                </div>
                <span className="panel-tag">{coverIds.length}/2</span>
              </div>
              <div className="guided-photo-row">
                {selectedAssets.map((asset) => {
                  const index = coverIds.indexOf(asset.id);
                  return (
                    <div key={asset.id} className="guided-photo-cell">
                      <PhotoTile
                        asset={asset}
                        selected={index >= 0}
                        badge={index >= 0 ? String(index + 1) : undefined}
                        onToggle={() => toggleCover(asset.id)}
                      />
                    </div>
                  );
                })}
              </div>

              <div className="guided-section-heading">
                <div>
                  <h3>{t('Ending photo (optional)')}</h3>
                  <p className="panel-note">{t('A quiet closing image. You can also end on the last chapter.')}</p>
                </div>
                <button
                  type="button"
                  className={`button button--ghost button--small${endingId ? '' : ' is-active'}`}
                  onClick={() => setEndingId(null)}
                >
                  {t('No ending photo')}
                </button>
              </div>
              <div className="guided-photo-row">
                {selectedAssets.map((asset) => (
                  <div key={asset.id} className="guided-photo-cell">
                    <PhotoTile asset={asset} selected={endingId === asset.id} onToggle={() => toggleEnding(asset.id)} />
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {step === 'arrange' ? (
            <div className="guided-arrange">
              <section className="guided-column">
                <div className="guided-section-heading">
                  <div>
                    <h3>{t('Unplaced photos')}</h3>
                    <p className="panel-note">{t('Select the photos for the next page.')}</p>
                  </div>
                  <span className="panel-tag">{effectiveTray.length}</span>
                </div>
                <div className="guided-progress" role="status">
                  <span>{t('Placed %s of %s').replace('%s', String(placedCount)).replace('%s', String(selectedIds.length))}</span>
                  <span className="guided-progress__track" aria-hidden="true">
                    <span className="guided-progress__bar" style={{ width: `${progress}%` }} />
                  </span>
                </div>
                {unplacedIds.length ? (
                  <div className="guided-photo-row guided-photo-row--compact">
                    {unplacedIds.map((id) => {
                      const asset = assetsById.get(id);
                      if (!asset) {
                        return null;
                      }
                      return (
                        <div key={id} className="guided-photo-cell">
                          <PhotoTile asset={asset} selected={effectiveTray.includes(id)} onToggle={() => toggleTray(id)} />
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="panel-note">{t('Every selected photo is placed. Continue to write the copy.')}</p>
                )}
                <label className="field">
                  <span>{t('Chapter name (optional)')}</span>
                  <input
                    value={section}
                    maxLength={60}
                    onChange={(event) => renameSection(event.target.value)}
                    placeholder={t('For example: Coastline')}
                  />
                </label>
                <div className="guided-inline-actions">
                  <button type="button" className="button button--ghost button--small" disabled={!unplacedIds.length} onClick={autoArrange}>
                    {t('Arrange the rest')}
                  </button>
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    disabled={!pages.length}
                    onClick={() => removePage(pages.length - 1)}
                  >
                    {t('Undo last page')}
                  </button>
                </div>
              </section>

              <section className="guided-column">
                <div className="guided-section-heading">
                  <div>
                    <h3>{t('Pages')}</h3>
                    <p className="panel-note">{t('The order becomes the reading order.')}</p>
                  </div>
                  <span className="panel-tag">{pages.length + (coverIds.length ? 1 : 0) + (endingId ? 1 : 0)}</span>
                </div>
                <div className="guided-page-list">
                  {coverIds.length ? (
                    <article className="guided-page-card">
                      <div className="guided-page-card__thumb">
                        <LayoutThumbnail templateId={coverTemplateFor(coverIds.length) ?? 'cover'} />
                      </div>
                      <div className="guided-page-card__copy">
                        <strong>{t('Cover')}</strong>
                        <span>{coverIds.map((id) => assetsById.get(id)?.name).filter(Boolean).join(' · ')}</span>
                      </div>
                    </article>
                  ) : null}
                  {pages.map((page, index) => (
                    <article className="guided-page-card" key={`${page.template}-${index}`}>
                      <div className="guided-page-card__thumb">
                        <LayoutThumbnail templateId={page.template} />
                      </div>
                      <div className="guided-page-card__copy">
                        <strong>{t(getTemplateLabel(page.template))}</strong>
                        <span>
                          {page.assetIds.map((id) => assetsById.get(id)?.name).filter(Boolean).join(' · ') ||
                            t('%s photos').replace('%s', String(page.assetIds.length))}
                        </span>
                        {page.section ? <span className="panel-tag">{page.section}</span> : null}
                      </div>
                      <button
                        type="button"
                        className="button button--ghost button--micro"
                        aria-label={t('Remove page')}
                        onClick={() => removePage(index)}
                      >
                        ×
                      </button>
                    </article>
                  ))}
                  {endingId ? (
                    <article className="guided-page-card">
                      <div className="guided-page-card__thumb">
                        <LayoutThumbnail templateId={endingTemplate()} />
                      </div>
                      <div className="guided-page-card__copy">
                        <strong>{t('Ending')}</strong>
                        <span>{assetsById.get(endingId)?.name ?? ''}</span>
                      </div>
                    </article>
                  ) : null}
                  {!pages.length && !coverIds.length ? (
                    <p className="panel-note">{t('No pages yet. Pick photos and a layout.')}</p>
                  ) : null}
                </div>
              </section>

              <section className="guided-column">
                <div className="guided-section-heading">
                  <div>
                    <h3>{t('Recommended layouts')}</h3>
                    <p className="panel-note">
                      {effectiveTray.length
                        ? t('For %s selected photos').replace('%s', String(effectiveTray.length))
                        : t('Select photos to see matching layouts.')}
                    </p>
                  </div>
                </div>

                {combinations.length > 1 && effectiveTray.length > 4 ? (
                  <div className="guided-combos">
                    {combinations.map((sizes) => (
                      <button
                        key={sizes.join('-')}
                        type="button"
                        className="guided-combo"
                        onClick={() => placeWithSizes(sizes)}
                      >
                        <span className="guided-combo__sizes">{sizes.join(' + ')}</span>
                        <span className="guided-combo__meta">{t('%s pages').replace('%s', String(sizes.length))}</span>
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="guided-template-grid">
                  {recommended.map((template) => (
                    <button key={template} type="button" className="guided-template" onClick={() => placeWithTemplate(template)}>
                      <LayoutThumbnail templateId={template} />
                      <span>{t(getTemplateLabel(template))}</span>
                      <small>{t('%s photos').replace('%s', String(templateSlotCount(template)))}</small>
                    </button>
                  ))}
                  {!recommended.length && effectiveTray.length <= 4 ? (
                    <p className="panel-note">
                      {t('Select 1 to 4 photos to see the layouts that fit them.')}
                    </p>
                  ) : null}
                </div>
              </section>
            </div>
          ) : null}

          {step === 'text' ? (
            <div className="guided-column">
              <div className="guided-section-heading">
                <div>
                  <h3>{t('Write the copy')}</h3>
                  <p className="panel-note">
                    {t('The layout is set. Fill the text, or let AI write a first draft from the photos.')}
                  </p>
                </div>
                <button
                  type="button"
                  className="button button--primary button--small"
                  disabled={copyBusy || !copyPages?.length}
                  onClick={() => void writeCopy()}
                >
                  {copyBusy ? t('Writing…') : t('Write with AI')}
                </button>
              </div>
              <div className="guided-text-list">
                {(copyPages ?? []).map((page) => {
                  const fields = copyFieldsForTemplate(page.template);
                  return (
                    <article className="guided-text-card" key={page.id}>
                      <div className="guided-text-card__head">
                        <div className="guided-page-card__thumb">
                          <LayoutThumbnail templateId={page.template} />
                        </div>
                        <div className="guided-text-card__title">
                          <strong>{t(getTemplateLabel(page.template))}</strong>
                          <span>
                            {countLabel(Object.values(page.slots).filter(Boolean).length, '1 photo', '%s photos')}
                            {page.section ? ` · ${page.section}` : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="button button--ghost button--small"
                          disabled={copyBusy}
                          onClick={() => void writeCopy([page.id])}
                        >
                          {t('Rewrite')}
                        </button>
                      </div>
                      <div className="guided-text-card__fields">
                        {fields.map((field) => {
                          const wide = field === 'body' || field === 'deck';
                          return (
                            <label key={field} className={`field${wide ? ' field--wide' : ''}`}>
                              <span>
                                {t(COPY_FIELD_LABELS[field])}
                                <em className="guided-field-limit">
                                  {String((page[field] ?? '').length)}/{COPY_FIELD_LIMITS[field]}
                                </em>
                              </span>
                              {field === 'body' ? (
                                <textarea
                                  rows={4}
                                  value={page.body}
                                  maxLength={COPY_FIELD_LIMITS.body}
                                  onChange={(event) => updateCopy(page.id, field, event.target.value)}
                                />
                              ) : (
                                <input
                                  value={page[field] ?? ''}
                                  maxLength={COPY_FIELD_LIMITS[field]}
                                  onChange={(event) => updateCopy(page.id, field, event.target.value)}
                                />
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ) : null}

          {error ? <p className="ai-dialog__error">{error}</p> : null}
          {notice ? <p className="panel-note guided-notice">{notice}</p> : null}
        </div>

        <footer className="ai-dialog__footer">
          <div className="ai-dialog__footer-actions">
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={!canGoBack}
              onClick={() => setStep(GUIDED_STEPS[stepIndex - 1])}
            >
              {t('Back')}
            </button>
            {step === 'text' ? (
              <button type="button" className="button button--primary button--small" disabled={copyBusy || !copyPages?.length} onClick={finish}>
                {t('Finish and edit')}
              </button>
            ) : (
              <button
                type="button"
                className="button button--primary button--small"
                disabled={
                  busy ||
                  pendingImports > 0 ||
                  (step === 'photos' && selectedIds.length === 0) ||
                  (step === 'cover' && coverIds.length === 0) ||
                  (step === 'arrange' && (!pages.length || unplacedIds.length > 0))
                }
                onClick={() => goTo(GUIDED_STEPS[stepIndex + 1] ?? step)}
              >
                {pendingImports > 0 ? t('Importing…') : t('Continue')}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
