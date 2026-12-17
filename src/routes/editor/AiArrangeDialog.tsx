import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../i18n';
import {
  analyzeAiPhotos,
  fetchAiStatus,
  generateAiPlans,
  type AiStatus,
} from '../../editor/api';
import { getAssetSource, getAssetThumbFallback } from '../../editor/assetResources';
import { confirmAction } from '../../ui/confirm';
import type { UnalbumPhoto } from '../../editor/api';
import { PhotoThumb } from '../../ui/PhotoThumb';
import { CloseIconButton } from '../../ui/CloseIconButton';
import { MarqueeGrid } from '../../ui/MarqueeGrid';
import type { Asset, AssetAnalysis } from '../../editor/types';
import { parseUrlLines, type UrlImportResult } from '../../editor/urlImport';
import {
  assetCacheKey,
  fileCacheKey,
  readCachedAnalysis,
  readCachedProfile,
  readCachedThumbnail,
  deleteCachedAnalysis,
  deleteCachedProfile,
  writeCachedAnalysis,
  writeCachedProfile,
  writeCachedThumbnail,
  type AiPhotoProfile,
} from '../../editor/aiCache';
import { getPageSlotOrder } from '../../editor/demoData';
import { createThumbnail, loadImageElement } from '../../editor/thumbnails';
import { enqueueAiPreAnalysis } from '../../editor/aiPreAnalysis';
import { ExperimentalBadge } from '../../ui/ExperimentalBadge';
import { useModalFocus } from '../../ui/useModalFocus';
import {
  aiTemplateLabel,
  normalizeAiPlanBundle,
  planPageCapacity,
  type AiPlan,
  type AiPlanBundle,
} from '../../editor/aiPlans';

export type AiPhoto = {
  id: string;
  kind: 'local' | 'asset';
  file?: File;
  asset?: Asset;
  assetId?: string;
  name: string;
  previewUrl: string;
  width: number;
  height: number;
  thumbnail: string;
  /** Existing AI tags/description; when set the request omits the pixels. */
  analysis?: AssetAnalysis;
  /** Locally cached scene/style/subject profile used by fast mode. */
  profile?: AiPhotoProfile;
};

type AiArrangeDialogProps = {
  open: boolean;
  maxPhotos?: number;
  onApply: (bundle: AiPlanBundle, plan: AiPlan, photos: AiPhoto[]) => Promise<void>;
  onClose: () => void;
  onImportUrls: (urls: string[]) => Promise<UrlImportResult>;
  onUploadPhotos: (files: File[]) => Promise<Array<Asset | null> | undefined>;
  uploadCompleted: number;
  uploadTotal: number;
  uploadProgressPercent: number;
  availableAssets: Asset[];
  unalbumPhotos: Array<{ photo: UnalbumPhoto; asset: Asset }>;
  unalbumLoading: boolean;
  unalbumHasMore: boolean;
  onLoadMoreUnalbum: () => void | Promise<void>;
  onImportUnalbumPhoto: (photo: UnalbumPhoto) => Promise<Asset | null>;
  /**
   * The pages the project already holds, in reading order. Passing them lets
   * the model adjust a finished layout instead of designing a new folio and
   * discarding the user's work.
   */
  existingPages?: Array<{ id: string; template: string; slots: Record<string, string | null> }>;
};

type Phase = 'select' | 'generating' | 'results' | 'applying';

const AI_STYLE_PRESETS = [
  {
    id: 'editorial',
    label: 'Restrained whitespace',
    description: 'Generous whitespace, few precise words, photos carry the page.',
    prompt: '整体克制、大量留白；主图突出，文字少而精准，让照片承担页面主角，避免营销腔。',
  },
  {
    id: 'impact',
    label: 'Visual impact',
    description: 'Large images, strong contrast, faster rhythm.',
    prompt: '强烈视觉冲击，大图和强对比，节奏更快，适合时尚、商业大片或强情绪照片。',
  },
  {
    id: 'quiet',
    label: 'Quiet journal',
    description: 'Soft paper tones, short lines, calm pacing.',
    prompt: '安静、柔和、手记感；纸色淡雅，短句，慢节奏，适合日常和私人叙事。',
  },
  {
    id: 'magazine',
    label: 'Magazine feature',
    description: 'Cover story structure with a clear editorial arc.',
    prompt: '杂志专题感，封面故事结构，图文并茂，有明确的起承转合和章节节奏。',
  },
] as const;

/** What an adjustment is allowed to touch; all three are on by default. */
const ADJUST_SCOPE_OPTIONS = [
  { id: 'order', label: 'Photo order' },
  { id: 'layout', label: 'Layout' },
  { id: 'copy', label: 'Copy text' },
] as const;

type AdjustScope = (typeof ADJUST_SCOPE_OPTIONS)[number]['id'];

function createPhotoId(file: File) {
  return `${file.name}:${file.size}:${file.lastModified}:${Math.random().toString(36).slice(2, 7)}`;
}

async function readPhoto(file: File): Promise<AiPhoto> {
  const previewUrl = URL.createObjectURL(file);
  const key = fileCacheKey(file);
  try {
    const [cached, profile] = await Promise.all([
      readCachedThumbnail(key),
      readCachedProfile(key),
    ]);
    if (cached) {
      return {
        id: createPhotoId(file),
        kind: 'local',
        file,
        name: file.name,
        previewUrl,
        thumbnail: cached.thumbnail,
        width: cached.width,
        height: cached.height,
        ...(profile ? { profile } : {}),
      };
    }
    const image = await loadImageElement(previewUrl);
    const thumbnail = createThumbnail(image);
    writeCachedThumbnail(key, thumbnail);
    return {
      id: createPhotoId(file),
      kind: 'local',
      file,
      name: file.name,
      previewUrl,
      ...thumbnail,
      ...(profile ? { profile } : {}),
    };
  } catch (error) {
    URL.revokeObjectURL(previewUrl);
    throw error;
  }
}

function hasUsableAnalysis(analysis: AssetAnalysis | undefined): analysis is AssetAnalysis {
  return Boolean(analysis && (analysis.description?.trim() || analysis.tags?.length));
}

async function readAssetPhoto(asset: Asset): Promise<AiPhoto> {
  const previewUrl = getAssetSource(asset, 'thumb') || getAssetSource(asset, 'preview') || asset.src;
  const key = assetCacheKey(asset);
  const [cachedThumbnail, cachedAnalysis, cachedProfile] = await Promise.all([
    readCachedThumbnail(key),
    readCachedAnalysis(key),
    readCachedProfile(key),
  ]);
  // Imported analysis wins when present; otherwise reuse what an earlier plan
  // already learned about this asset. The pixels are still sent below unless
  // fast mode already has a profile.
  const analysis = hasUsableAnalysis(asset.analysis)
    ? asset.analysis
    : cachedAnalysis ?? undefined;
  const profile =
    cachedProfile ??
    (analysis
      ? {
          description: analysis.description,
          tags: analysis.tags,
          ...(asset.width && asset.height ? { aspect: asset.width / asset.height } : {}),
          ...(asset.width && asset.height
            ? {
                orientation:
                  asset.width > asset.height * 1.15
                    ? ('landscape' as const)
                    : asset.height > asset.width * 1.15
                      ? ('portrait' as const)
                      : ('square' as const),
              }
            : {}),
          source: analysis.source ?? 'imported',
          analyzedAt: analysis.analyzedAt,
        }
      : undefined);

  if (cachedThumbnail) {
    return {
      id: `asset:${asset.id}`,
      kind: 'asset',
      asset,
      assetId: asset.id,
      name: asset.name,
      previewUrl,
      thumbnail: cachedThumbnail.thumbnail,
      width: cachedThumbnail.width,
      height: cachedThumbnail.height,
      ...(analysis ? { analysis } : {}),
      ...(profile ? { profile } : {}),
    };
  }

  let image: HTMLImageElement;
  try {
    image = await loadImageElement(previewUrl, true);
  } catch {
    image = await loadImageElement(previewUrl);
  }
  try {
    const thumbnail = createThumbnail(image);
    writeCachedThumbnail(key, thumbnail);
    return {
      id: `asset:${asset.id}`,
      kind: 'asset',
      asset,
      assetId: asset.id,
      name: asset.name,
      previewUrl,
      ...thumbnail,
      ...(analysis ? { analysis } : {}),
      ...(profile ? { profile } : {}),
    };
  } catch {
    throw new Error('Unable to read this image thumbnail. Upload the file instead.');
  }
}

function photoCacheKey(photo: AiPhoto) {
  if (photo.asset) {
    return assetCacheKey(photo.asset);
  }
  return photo.file ? fileCacheKey(photo.file) : null;
}

/** Reuse the plan copy as a compact, locally cached profile next time. */
function cachePlanAnalysis(photos: AiPhoto[], bundle: AiPlanBundle) {
  bundle.plans.forEach((plan) => {
    plan.pages.forEach((page) => {
      const slots = getPageSlotOrder({ template: page.template, customTemplate: null });
      page.assetIndexes.forEach((index, slotIndex) => {
        if (index < 0) {
          return;
        }
        const photo = photos[index];
        const key = photo ? photoCacheKey(photo) : null;
        if (!photo || !key) {
          return;
        }
        const description = [page.title, page.deck, page.body, page.caption]
          .map((part) => part?.trim())
          .filter(Boolean)
          .join('。')
          .slice(0, 500);
        if (!description) {
          return;
        }
        const aspect = photo.width && photo.height ? photo.width / photo.height : undefined;
        const orientation =
          aspect === undefined
            ? undefined
            : aspect > 1.15
              ? ('landscape' as const)
              : aspect < 1 / 1.15
                ? ('portrait' as const)
                : ('square' as const);
        const crop = page.crops?.[slots[slotIndex] ?? ''];
        const visible = crop ? Math.min(100, 100 / Math.max(1, crop.scale)) : null;
        const subject =
          crop && visible
            ? {
                x: Math.min(100 - visible, Math.max(0, crop.x - visible / 2)),
                y: Math.min(100 - visible, Math.max(0, crop.y - visible / 2)),
                width: visible,
                height: visible,
              }
            : undefined;
        const tags = [plan.name, page.kicker, orientation ? `画幅:${orientation}` : '']
          .map((tag) => tag?.trim())
          .filter((tag): tag is string => Boolean(tag))
          .slice(0, 4);
        writeCachedAnalysis(key, {
          description,
          tags,
          source: 'ai-plan',
          analyzedAt: new Date().toISOString(),
        });
        writeCachedProfile(key, {
          description,
          tags,
          ...(subject ? { subject } : {}),
          ...(aspect !== undefined ? { aspect } : {}),
          ...(orientation ? { orientation } : {}),
          source: 'ai-plan',
          analyzedAt: new Date().toISOString(),
        });
      });
    });
  });
}

function localizeAiError(message: string, t: (key: string) => string) {
  if (/^All AI providers failed/i.test(message)) {
    return t('All AI providers failed. Check the interface pool and try again.');
  }
  if (/^AI connection failed/i.test(message)) {
    return t('AI connection failed. Check the interface settings.');
  }
  if (/Network connection failed|Failed to fetch|NetworkError|temporarily unavailable|Request failed \(5\d\d\)/i.test(message)) {
    return t('AI service is temporarily unavailable. Please try again in a moment.');
  }
  if (/Request failed/i.test(message)) {
    return t('AI arrangement could not be completed. Please try again.');
  }
  return t(message);
}

function localizeProviderReason(reason: string, t: (key: string) => string) {
  const timeout = /^Timed out after (\d+)s\.?$/i.exec(reason);
  if (timeout) {
    return t('Timed out after %ss.').replace('%s', timeout[1]);
  }
  const noContent = /^The provider accepted the request but sent no content for (\d+)s\.?$/i.exec(reason);
  if (noContent) {
    return t('The provider accepted the request but sent no content for %ss.').replace('%s', noContent[1]);
  }
  const stoppedSending = /^The provider stopped sending for (\d+)s\.?$/i.exec(reason);
  if (stoppedSending) {
    return t('The provider stopped sending for %ss.').replace('%s', stoppedSending[1]);
  }
  const didNotFinish = /^The provider did not finish within (\d+)s\.?$/i.exec(reason);
  if (didNotFinish) {
    return t('The provider did not finish within %ss.').replace('%s', didNotFinish[1]);
  }
  if (/token limit/i.test(reason)) {
    return t('The response hit the token limit before finishing.');
  }
  if (/unknown page template|unknown page colour|had no usable pages|without photo references/i.test(reason)) {
    return t('The response used an invalid page layout.');
  }
  if (/^Skipped because/i.test(reason) || /Skipped because/i.test(reason)) {
    return t('Skipped: the earlier providers used the whole time budget.');
  }
  const http = /^HTTP (\d{3})/i.exec(reason);
  if (http) {
    return t('The provider returned HTTP %s.').replace('%s', http[1]);
  }
  if (/empty message/i.test(reason)) {
    return t('The provider returned an empty response.');
  }
  if (/cut the response off/i.test(reason)) {
    return t('The response was cut off before it finished.');
  }
  if (/did not include any plans/i.test(reason)) {
    return t('The response did not contain any usable plans.');
  }
  if (/non-JSON|did not return valid JSON/i.test(reason)) {
    return t('The provider returned a non-JSON response.');
  }
  if (/fetch failed|ECONNRESET|ENOTFOUND|socket hang up/i.test(reason)) {
    return t('The network connection to the provider failed.');
  }
  return reason;
}

type AiErrorReport = { headline: string; details: string[]; raw: string };

function describeAiError(message: string, t: (key: string) => string): AiErrorReport {
  const statusMatch = /\[HTTP (\d{3})\]$/i.exec(message);
  if (statusMatch && !/^All AI providers failed/i.test(message)) {
    const status = statusMatch[1];
    const explanation =
      status === '502' || status === '503' || status === '504'
        ? t('The gateway or service failed before the AI providers answered.')
        : t('The server rejected the request.');
    return {
      headline: t('The server returned HTTP %s.').replace('%s', status),
      details: [explanation],
      raw: message,
    };
  }
  if (/Network connection failed|Failed to fetch|NetworkError/i.test(message)) {
    return {
      headline: t('Could not reach the server.'),
      details: [t('The request was interrupted before any AI provider answered. Check the network and try again.')],
      raw: message,
    };
  }

  const providerFailure = /^All AI providers failed\.?\s*/i.test(message);
  if (providerFailure) {
    const rest = message.replace(/^All AI providers failed\.?\s*/i, '').trim();
    const details = rest
      .split('|')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const separator = entry.indexOf(':');
        const name = separator > 0 ? entry.slice(0, separator).trim() : '';
        const reason = separator > 0 ? entry.slice(separator + 1).trim() : entry;
        return `${name}${name ? '：' : ''}${localizeProviderReason(reason, t)}`;
      });
    return { headline: t('AI arrangement failed on every provider.'), details, raw: message };
  }

  const headline = localizeAiError(message, t);
  return { headline, details: [], raw: headline === message ? '' : message };
}

function isTransientAiError(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return /Network connection failed|Failed to fetch|NetworkError|temporarily unavailable|Request failed \(5\d\d\)|All AI providers failed/i.test(
    message,
  );
}

function rawErrorMessage(error: unknown) {
  if (!(error instanceof Error)) {
    return '';
  }
  const status = (error as { status?: number }).status;
  return status ? `${error.message} [HTTP ${status}]` : error.message;
}

function AiErrorReportView({
  report,
  t,
}: {
  report: AiErrorReport;
  t: (key: string) => string;
}) {
  return (
    <div className="ai-dialog__error-block" role="alert">
      <p className="ai-dialog__error">{report.headline}</p>
      {report.details.length ? (
        <ul className="ai-dialog__error-list">
          {report.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      ) : null}
      {report.raw ? (
        <details className="ai-dialog__error-raw">
          <summary>{t('Technical details')}</summary>
          <code>{report.raw}</code>
        </details>
      ) : null}
      <p className="ai-dialog__error-hint">
        {t('If this keeps failing, check the AI provider settings (endpoint URL, model, and API key).')}
      </p>
    </div>
  );
}

function formatElapsed(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}:${String(rest).padStart(2, '0')}` : `${rest}s`;
}

function readBuildId() {
  if (typeof document === 'undefined') {
    return null;
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="ff-build"]');
  return typeof meta?.content === 'string' && meta.content.trim() ? meta.content.trim() : null;
}

export function AiArrangeDialog({
  open,
  maxPhotos: maxPhotosProp,
  onApply,
  onClose,
  onImportUrls,
  onUploadPhotos,
  uploadCompleted,
  uploadTotal,
  uploadProgressPercent,
  availableAssets,
  unalbumPhotos,
  unalbumLoading,
  unalbumHasMore,
  onLoadMoreUnalbum,
  onImportUnalbumPhoto,
  existingPages,
}: AiArrangeDialogProps) {
  const t = useT();
  const [buildId] = useState(readBuildId);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [photos, setPhotos] = useState<AiPhoto[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);

  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadBatchTotal, setUploadBatchTotal] = useState(0);
  const [uploadedAssets, setUploadedAssets] = useState<Asset[]>([]);
  const [basePrompt, setBasePrompt] = useState('');
  const [stylePresetId, setStylePresetId] = useState<(typeof AI_STYLE_PRESETS)[number]['id']>('editorial');
  const [ideas, setIdeas] = useState('');
  // Whether this run adjusts the pages the project already has (`adjust`) or
  // designs a new folio from the selected photos (`rebuild`).
  const [adjustMode, setAdjustMode] = useState<'adjust' | 'rebuild'>('adjust');
  const [adjustScope, setAdjustScope] = useState<AdjustScope[]>(['order', 'layout', 'copy']);
  const [phase, setPhase] = useState<Phase>('select');
  const [fastMode, setFastMode] = useState(() => {
    try {
      return window.localStorage.getItem('finalfolio-ai-fast-mode') !== '0';
    } catch {
      return true;
    }
  });
  const [analysisProgress, setAnalysisProgress] = useState<{ done: number; total: number } | null>(null);
  const [bundle, setBundle] = useState<AiPlanBundle | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [sourcePanel, setSourcePanel] = useState<'none' | 'upload' | 'url'>('none');
  const sourcePanelRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (sourcePanel === 'none') {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      sourcePanelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [sourcePanel]);
  const [importingUnalbumIds, setImportingUnalbumIds] = useState<Set<string>>(new Set());
  // UnAlbum photos that were picked but are still being copied into the
  // library. They stay selected while the copy runs so a range or a rubber band
  // behaves exactly like it does for photos that are already stored.
  const [selectedRemoteIds, setSelectedRemoteIds] = useState<Set<string>>(new Set());
  const [importUrlValue, setImportUrlValue] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const readingAssetRef = useRef<string | null>(null);
  const anchorTileKeyRef = useRef<string | null>(null);
  const selectedRemoteRef = useRef<Set<string>>(new Set());
  const photosRef = useRef<AiPhoto[]>([]);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(dialogRef, { active: open });

  photosRef.current = photos;
  const maxPhotos = Math.max(0, Math.min(status?.maxImages ?? 50, maxPhotosProp ?? 50));
  const selectedPlan = useMemo(
    () => bundle?.plans.find((plan) => plan.id === selectedPlanId) ?? bundle?.plans[0] ?? null,
    [bundle, selectedPlanId],
  );
  const quotaExhausted = status
    ? (status.remaining.total !== null && status.remaining.total <= 0) ||
      (status.remaining.daily !== null && status.remaining.daily <= 0)
    : false;
  const selectedAssetIds = useMemo(
    () => new Set(photos.filter((photo) => photo.kind === 'asset').map((photo) => photo.assetId).filter(Boolean)),
    [photos],
  );
  const allAssets = useMemo(() => {
    const merged = new Map<string, Asset>();
    availableAssets.forEach((asset) => merged.set(asset.id, asset));
    uploadedAssets.forEach((asset) => {
      if (!merged.has(asset.id)) {
        merged.set(asset.id, asset);
      }
    });
    return Array.from(merged.values());
  }, [availableAssets, uploadedAssets]);
  const localPhotos = useMemo(() => photos.filter((photo) => photo.kind === 'local'), [photos]);
  const assetsById = useMemo(() => new Map(allAssets.map((asset) => [asset.id, asset])), [allAssets]);
  const hasExistingLayout = Boolean(existingPages?.length);
  /** The current layout in a form the model can act on: template + photo names. */
  const existingLayout = useMemo(
    () =>
      (existingPages ?? []).map((page) => ({
        template: page.template,
        photos: Object.values(page.slots)
          .map((id) => (typeof id === 'string' ? assetsById.get(id)?.name ?? '' : ''))
          .filter(Boolean),
      })),
    [existingPages, assetsById],
  );
  // One ordered list of every tile in the grid: library assets first, then the
  // UnAlbum photos rendered after them. Shift ranges and the rubber band walk
  // this order, so remote photos are selectable like any other photo.
  const tileOrder = useMemo(
    () => [
      ...allAssets.map((asset) => ({ key: `asset:${asset.id}`, asset, photo: null as UnalbumPhoto | null })),
      ...unalbumPhotos.map(({ photo, asset }) => ({ key: `unalbum:${photo.id}`, asset, photo })),
    ],
    [allAssets, unalbumPhotos],
  );
  const pendingRemoteImports = useMemo(
    () => Array.from(selectedRemoteIds).filter((photoId) => importingUnalbumIds.has(photoId)).length,
    [selectedRemoteIds, importingUnalbumIds],
  );
  const analyzedSelectedCount = useMemo(
    () => photos.filter((photo) => photo.profile || photo.analysis).length,
    [photos],
  );
  const uploadTotalCount = Math.max(uploadBatchTotal, uploadTotal, 1);
  const uploadDoneCount = Math.min(uploadCompleted, uploadTotalCount);

  useEffect(() => {
    let cancelled = false;
    void fetchAiStatus()
      .then((nextStatus) => {
        if (!cancelled) {
          setStatus(nextStatus);
          setBasePrompt(nextStatus.prompt);
        }
      })
      .catch((statusFetchError) => {
        if (!cancelled) {
          setStatusError(rawErrorMessage(statusFetchError) || t('Unable to load AI settings.'));
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      photosRef.current.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
    },
    [],
  );

  // Library photos that were never analysed get queued in the background as
  // soon as the dialog opens, so generating a plan does not wait for them.
  useEffect(() => {
    if (!open) {
      return;
    }
    enqueueAiPreAnalysis(allAssets);
  }, [open, allAssets]);

  // Opening the dialog on a project that already has pages preselects the
  // photos those pages use. "Adjust my layout" is impossible with an empty
  // selection, and re-picking eight photos by hand before every adjustment is
  // exactly the friction this dialog is supposed to remove.
  const seededLayoutRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !existingPages?.length || photosRef.current.length) {
      return;
    }
    const signature = existingPages.map((page) => page.id).join('|');
    if (seededLayoutRef.current === signature) {
      return;
    }
    if (maxPhotos <= 0) {
      // The ceiling arrives with the AI status; try again once it is known.
      return;
    }
    const usedIds = Array.from(
      new Set(
        existingPages.flatMap((page) =>
          Object.values(page.slots).filter((id): id is string => typeof id === 'string' && Boolean(id)),
        ),
      ),
    );
    const usedAssets = usedIds
      .map((id) => assetsById.get(id))
      .filter((asset): asset is Asset => Boolean(asset))
      // Never overshoot the selection ceiling: that would pop an error dialog
      // the moment the AI dialog opens.
      .slice(0, maxPhotos);
    if (!usedAssets.length) {
      // Wait for the library to arrive before giving up on the seed.
      if (assetsById.size > 0) {
        seededLayoutRef.current = signature;
      }
      return;
    }
    seededLayoutRef.current = signature;
    void addAssetPhotos(usedAssets);
  }, [open, existingPages, assetsById, maxPhotos]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      return;
    }
    abortRef.current?.abort();
    setPhase((current) => (current === 'generating' ? (bundle ? 'results' : 'select') : current));
  }, [bundle, open]);

  useEffect(() => {
    if (phase !== 'generating') {
      return;
    }

    const startedAt = Date.now();
    setElapsedSeconds(0);
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      if (phase === 'generating') {
        abortRef.current?.abort();
      }
      if (phase !== 'applying') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, open, phase]);

  async function addFiles(fileList: FileList | File[]) {
    if (readingFiles || uploadingFiles) {
      return;
    }

    const incoming = Array.from(fileList).filter((file) => file.type.startsWith('image/'));
    if (!incoming.length) {
      return;
    }

    const existingKeys = new Set(
      photos
        .filter((photo) => photo.kind === 'local' && photo.file)
        .map((photo) => `${photo.file!.name}:${photo.file!.size}:${photo.file!.lastModified}`),
    );
    const unique = incoming.filter((file) => !existingKeys.has(`${file.name}:${file.size}:${file.lastModified}`));
    const available = Math.max(0, maxPhotos - photos.length);
    const accepted = unique.slice(0, available);
    if (!accepted.length) {
      setError(
        t('You can select up to %s photos.').replace('%s', String(maxPhotos)),
      );
      return;
    }

    setReadingFiles(true);
    setError(null);
    let nextPhotos: AiPhoto[] = [];
    try {
      nextPhotos = await Promise.all(accepted.map(readPhoto));
      setPhotos((current) => [...current, ...nextPhotos]);
      if (unique.length > accepted.length) {
        setError(t('Only the first %s photos were added.').replace('%s', String(accepted.length)));
      }
    } catch (readError) {
      setError(readError instanceof Error ? readError.message : t('Unable to read one of the selected photos.'));
    } finally {
      setReadingFiles(false);
    }

    if (!nextPhotos.length) {
      return;
    }

    // Upload immediately so applying a plan stays fast. If an upload fails, the
    // photo remains local and the apply step can retry it.
    setUploadingFiles(true);
    setUploadBatchTotal(accepted.length);
    try {
      const uploaded = await onUploadPhotos(accepted);
      if (uploaded) {
        const uploadedList = uploaded.filter((asset): asset is Asset => Boolean(asset));
        setUploadedAssets((current) => {
          const merged = new Map(current.map((asset) => [asset.id, asset]));
          uploadedList.forEach((asset) => merged.set(asset.id, asset));
          return Array.from(merged.values());
        });
        setPhotos((current) =>
          current.map((photo) => {
            const index = nextPhotos.findIndex((entry) => entry.id === photo.id);
            const asset = index >= 0 ? uploaded[index] : null;
            if (!asset) {
              return photo;
            }
            URL.revokeObjectURL(photo.previewUrl);
            return {
              ...photo,
              kind: 'asset',
              asset,
              assetId: asset.id,
              file: undefined,
              name: asset.name,
              previewUrl: getAssetSource(asset, 'thumb') || getAssetSource(asset, 'preview') || asset.src,
              ...(hasUsableAnalysis(asset.analysis) ? { analysis: asset.analysis } : {}),
            };
          }),
        );
      }
    } catch (uploadError) {
      setError(uploadError instanceof Error ? t(uploadError.message) : t('Unable to upload the selected photos.'));
    } finally {
      setUploadingFiles(false);
      setUploadBatchTotal(0);
    }
  }

  function removePhoto(id: string) {
    setPhotos((current) => {
      const photo = current.find((entry) => entry.id === id);
      if (photo?.kind === 'local') {
        URL.revokeObjectURL(photo.previewUrl);
      }
      return current.filter((entry) => entry.id !== id);
    });
  }

  async function addAssetPhotos(candidates: Asset[]) {
    if (!candidates.length) {
      return 0;
    }

    // Track the ceiling locally: a marquee or a Shift range adds many photos in
    // one event, long before the next render refreshes `photos`.
    const present = new Set(
      photosRef.current.map((photo) => photo.assetId).filter((assetId): assetId is string => Boolean(assetId)),
    );
    let count = photosRef.current.length;
    let added = 0;

    for (const asset of candidates) {
      if (present.has(asset.id)) {
        continue;
      }
      if (count >= maxPhotos) {
        setError(t('You can select up to %s photos.').replace('%s', String(maxPhotos)));
        break;
      }

      present.add(asset.id);
      count += 1;
      if (readingAssetRef.current === asset.id) {
        continue;
      }

      readingAssetRef.current = asset.id;
      try {
        const photo = await readAssetPhoto(asset);
        setPhotos((current) =>
          current.some((entry) => entry.assetId === asset.id) ? current : [...current, photo],
        );
        added += 1;
      } catch (readError) {
        present.delete(asset.id);
        count -= 1;
        setError(readError instanceof Error ? t(readError.message) : t('Unable to read one of the selected photos.'));
      } finally {
        readingAssetRef.current = null;
      }
    }

    return added;
  }

  async function addAssetPhoto(asset: Asset) {
    await addAssetPhotos([asset]);
  }

  function removeAssetFromPhotos(assetId: string) {
    removePhoto(`asset:${assetId}`);
  }

  function setRemoteSelected(photoId: string, selected: boolean) {
    const next = new Set(selectedRemoteRef.current);
    if (selected) {
      next.add(photoId);
    } else {
      next.delete(photoId);
    }
    selectedRemoteRef.current = next;
    setSelectedRemoteIds(next);
  }

  function atPhotoLimit() {
    return photosRef.current.length + selectedRemoteRef.current.size >= maxPhotos;
  }

  /**
   * Copies one UnAlbum photo into the library. The tile is marked as importing
   * until the copy lands, then the photo joins the arrangement as a normal
   * selected asset, so a click never looks like it silently became a selection.
   */
  async function importRemotePhoto(photo: UnalbumPhoto) {
    setImportingUnalbumIds((current) => new Set(current).add(photo.id));
    try {
      const imported = await onImportUnalbumPhoto(photo);
      if (!imported) {
        setError(t('Unable to import this photo from UnAlbum.'));
        return;
      }
      // The user may have unselected the tile while the copy was running.
      if (!selectedRemoteRef.current.has(photo.id)) {
        return;
      }
      setRemoteSelected(photo.id, false);
      await addAssetPhotos([imported]);
    } catch (importFailure) {
      setError(
        importFailure instanceof Error
          ? localizeAiError(importFailure.message, t)
          : t('Unable to import this photo from UnAlbum.'),
      );
    } finally {
      setRemoteSelected(photo.id, false);
      setImportingUnalbumIds((current) => {
        const next = new Set(current);
        next.delete(photo.id);
        return next;
      });
    }
  }

  function selectRemotePhoto(photo: UnalbumPhoto) {
    if (selectedRemoteRef.current.has(photo.id)) {
      return;
    }
    if (atPhotoLimit()) {
      setError(t('You can select up to %s photos.').replace('%s', String(maxPhotos)));
      return;
    }
    setRemoteSelected(photo.id, true);
    // A tile that is still copying must not start a second copy.
    if (!importingUnalbumIds.has(photo.id)) {
      void importRemotePhoto(photo);
    }
  }

  function toggleRemotePhoto(photo: UnalbumPhoto) {
    if (selectedRemoteRef.current.has(photo.id)) {
      setRemoteSelected(photo.id, false);
      return;
    }
    selectRemotePhoto(photo);
  }

  function handleRemoteTileClick(
    photo: UnalbumPhoto,
    event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) {
    const key = `unalbum:${photo.id}`;
    if (event.shiftKey) {
      selectTileRange(key);
      return;
    }
    anchorTileKeyRef.current = key;
    toggleRemotePhoto(photo);
  }

  /**
   * Shift-click adds every tile between the last plain click and this one. It
   * never removes: the working set may already hold photos the user picked on
   * purpose, and a range gesture must not silently drop them.
   */
  function selectTileRange(targetKey: string) {
    const anchorKey = anchorTileKeyRef.current;
    if (!anchorKey) {
      anchorTileKeyRef.current = targetKey;
      return;
    }
    const from = tileOrder.findIndex((entry) => entry.key === anchorKey);
    const to = tileOrder.findIndex((entry) => entry.key === targetKey);
    if (from < 0 || to < 0) {
      anchorTileKeyRef.current = targetKey;
      return;
    }

    const [start, end] = from <= to ? [from, to] : [to, from];
    const assets: Asset[] = [];
    const remotes: UnalbumPhoto[] = [];
    for (const entry of tileOrder.slice(start, end + 1)) {
      if (entry.photo) {
        if (!selectedRemoteRef.current.has(entry.photo.id)) {
          remotes.push(entry.photo);
        }
      } else if (!selectedAssetIds.has(entry.asset.id)) {
        assets.push(entry.asset);
      }
    }

    if (assets.length) {
      void addAssetPhotos(assets);
    }
    remotes.forEach((photo) => selectRemotePhoto(photo));
  }

  function handleAssetTileClick(asset: Asset, event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const key = `asset:${asset.id}`;
    if (event.shiftKey) {
      selectTileRange(key);
      return;
    }
    anchorTileKeyRef.current = key;
    if (selectedAssetIds.has(asset.id)) {
      removeAssetFromPhotos(asset.id);
      return;
    }
    void addAssetPhotos([asset]);
  }

  function handleMarqueeSelect(ids: string[]) {
    if (!ids.length) {
      return;
    }
    const candidates = ids
      .filter((id) => !id.startsWith('unalbum:'))
      .map((id) => allAssets.find((asset) => asset.id === id))
      .filter((asset): asset is Asset => asset !== undefined && !selectedAssetIds.has(asset.id));
    if (candidates.length) {
      void addAssetPhotos(candidates);
    }

    for (const rawId of ids) {
      if (!rawId.startsWith('unalbum:')) {
        continue;
      }
      const photoId = rawId.slice('unalbum:'.length);
      const entry = unalbumPhotos.find(({ photo }) => photo.id === photoId);
      if (entry && !selectedRemoteRef.current.has(photoId)) {
        selectRemotePhoto(entry.photo);
      }
    }
  }

  async function handleImportUrl() {
    const urls = parseUrlLines(importUrlValue);
    if (!urls.length || importBusy) {
      return;
    }

    const available = Math.max(0, maxPhotos - photosRef.current.length);
    if (!available) {
      setImportError(t('You can select up to %s photos.').replace('%s', String(maxPhotos)));
      return;
    }

    const accepted = urls.slice(0, available);
    const skipped = urls.slice(available);
    setImportBusy(true);
    setImportError(null);
    try {
      const result = await onImportUrls(accepted);
      await addAssetPhotos(result.assets);
      const failedUrls = [...skipped, ...result.failedUrls];
      if (failedUrls.length) {
        setImportUrlValue(failedUrls.join('\n'));
        setImportError(
          skipped.length
            ? t('You can select up to %s photos.').replace('%s', String(maxPhotos))
            : t('%s URLs could not be imported.').replace('%s', String(result.failedUrls.length)),
        );
      } else {
        setImportUrlValue('');
      }
    } catch (importFailure) {
      setImportError(importFailure instanceof Error ? localizeAiError(importFailure.message, t) : t('Unable to import these URLs.'));
    } finally {
      setImportBusy(false);
    }
  }

  async function selectAllPhotos() {
    const remaining = maxPhotos - photos.length;
    if (remaining <= 0) {
      return;
    }
    const candidates = allAssets
      .filter((asset) => !selectedAssetIds.has(asset.id))
      .slice(0, remaining);
    await addAssetPhotos(candidates);
  }

  function clearAllPhotos() {
    photos.forEach((photo) => removePhoto(photo.id));
    Array.from(selectedRemoteRef.current).forEach((photoId) => setRemoteSelected(photoId, false));
  }

  async function regenerateWithStyle(nextStyleId: (typeof AI_STYLE_PRESETS)[number]['id']) {
    if (nextStyleId === stylePresetId) {
      return;
    }
    const confirmed = await confirmAction({
      title: t('Switch style and regenerate?'),
      body: t(
        'The current plans will be replaced. Pages already applied to your folio stay as they are until you apply a new plan.',
      ),
      confirmLabel: t('Regenerate'),
      tone: 'default',
    });
    if (!confirmed) {
      return;
    }
    setStylePresetId(nextStyleId);
    await handleGenerate(nextStyleId);
  }

  /** Analyse the given photos in batches of eight and cache their profiles. */
  async function analysePhotos(
    targets: Array<{ photo: AiPhoto; index: number }>,
    signal: AbortSignal,
  ) {
    const profilesByIndex = new Map<number, AiPhotoProfile>();
    if (!targets.length) {
      return profilesByIndex;
    }
    setAnalysisProgress({ done: 0, total: targets.length });
    let done = 0;
    for (let offset = 0; offset < targets.length; offset += 8) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const batch = targets.slice(offset, offset + 8);
      try {
        const analysis = await analyzeAiPhotos(
          batch.map(({ photo }) => ({
            name: photo.name,
            width: photo.width,
            height: photo.height,
            dataUrl: photo.thumbnail,
          })),
          signal,
        );
        analysis.profiles.forEach((profile) => {
          const target = batch[profile.index];
          if (!target) {
            return;
          }
          const nextProfile: AiPhotoProfile = {
            description: profile.description,
            tags: profile.tags,
            ...(profile.subject ? { subject: profile.subject } : {}),
            ...(typeof profile.aspect === 'number' ? { aspect: profile.aspect } : {}),
            ...(profile.orientation ? { orientation: profile.orientation } : {}),
            source: 'ai-analysis',
            analyzedAt: new Date().toISOString(),
          };
          profilesByIndex.set(target.index, nextProfile);
          const key = photoCacheKey(target.photo);
          if (key) {
            writeCachedProfile(key, nextProfile);
          }
        });
      } catch (analysisError) {
        if (signal.aborted) {
          throw analysisError;
        }
        // Keep going with thumbnails for this batch.
      }
      done += batch.length;
      setAnalysisProgress({ done, total: targets.length });
    }
    if (profilesByIndex.size) {
      setPhotos((current) =>
        current.map((photo, index) =>
          profilesByIndex.has(index) ? { ...photo, profile: profilesByIndex.get(index) } : photo,
        ),
      );
    }
    return profilesByIndex;
  }

  /** Forget the cached read of the selected photos and analyse them again. */
  async function handleReanalyseSelected() {
    if (!photos.length || phase !== 'select') {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    try {
      photos.forEach((photo) => {
        const key = photoCacheKey(photo);
        if (key) {
          deleteCachedProfile(key);
          deleteCachedAnalysis(key);
        }
      });
      setPhotos((current) =>
        current.map((photo) => {
          const { profile: _profile, analysis: _analysis, ...rest } = photo;
          return rest;
        }),
      );
      await analysePhotos(
        photos.map((photo, index) => ({ photo, index })),
        controller.signal,
      );
    } catch (reanalyseError) {
      if (!controller.signal.aborted) {
        setError(rawErrorMessage(reanalyseError) || t('Unable to analyse these photos.'));
      }
    } finally {
      setAnalysisProgress(null);
      abortRef.current = null;
    }
  }

  async function handleGenerate(styleOverride?: (typeof AI_STYLE_PRESETS)[number]['id']) {
    if (!photos.length || !status?.enabled || quotaExhausted || phase === 'generating' || pendingRemoteImports > 0) {
      return;
    }

    setPhase('generating');
    setError(null);
    setBundle(null);
    setSelectedPlanId(null);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const stylePreset =
        AI_STYLE_PRESETS.find((preset) => preset.id === (styleOverride ?? stylePresetId)) ?? AI_STYLE_PRESETS[0];
      const composedPrompt = [
        basePrompt,
        `用户偏好的风格是：【${t(stylePreset.label)}】。${stylePreset.prompt}`,
        ideas.trim() ? `用户补充要求是：【${ideas.trim()}】` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      // Fast mode analyses each photo once and reuses the cached profile. If a
      // batch fails, those photos fall back to their thumbnails; analysis never
      // blocks the layout.
      let profilesByIndex = new Map<number, AiPhotoProfile>();
      if (fastMode) {
        profilesByIndex = await analysePhotos(
          photos
            .map((photo, index) => ({ photo, index }))
            .filter(({ photo }) => !photo.profile && !photo.analysis),
          controller.signal,
        );
      }

      const requestPlans = () =>
        generateAiPlans(
          {
            images: photos.map((photo, index) => {
              const profile = profilesByIndex.get(index) ?? photo.profile;
              const profileOnly = fastMode && Boolean(profile);
              return {
                name: photo.name,
                width: photo.width,
                height: photo.height,
                dataUrl: profileOnly ? '' : photo.thumbnail,
                ...(profile
                  ? {
                      profile: {
                        description: profile.description,
                        tags: profile.tags,
                        ...(profile.subject ? { subject: profile.subject } : {}),
                        ...(typeof profile.aspect === 'number' ? { aspect: profile.aspect } : {}),
                        ...(profile.orientation ? { orientation: profile.orientation } : {}),
                      },
                    }
                  : {}),
                ...(!profileOnly && photo.analysis
                  ? { analysis: { description: photo.analysis.description, tags: photo.analysis.tags } }
                  : {}),
              };
            }),
            prompt: composedPrompt,
            ...(hasExistingLayout
              ? {
                  existing: existingLayout,
                  mode: adjustMode,
                  // A rebuild ignores the old layout entirely, so a scope would
                  // only confuse the model.
                  scope: adjustMode === 'adjust' ? adjustScope : [],
                }
              : {}),
          },
          controller.signal,
        );

      let response;
      const attemptStartedAt = Date.now();
      try {
        response = await requestPlans();
      } catch (firstError) {
        // Retry once for transient failures, including a slow failure, but never
        // double a request that already spent the full pool budget.
        const spentMs = Date.now() - attemptStartedAt;
        const worthRetrying = spentMs < 75_000;
        if (controller.signal.aborted || !worthRetrying || !isTransientAiError(firstError)) {
          throw firstError;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        if (controller.signal.aborted) {
          throw firstError;
        }
        response = await requestPlans();
      }
      const nextBundle = normalizeAiPlanBundle(response, response.prompt || composedPrompt, photos.length);
      cachePlanAnalysis(photos, nextBundle);
      setBundle(nextBundle);
      setSelectedPlanId(nextBundle.plans[0]?.id ?? null);
      setPhase('results');
    } catch (generateError) {
      if (controller.signal.aborted) {
        setPhase('select');
        return;
      }
      // Keep the raw server message: the renderer turns it into a readable,
      // per-provider explanation, and the raw text stays available for support.
      setError(rawErrorMessage(generateError) || t('AI arrangement failed. Try again.'));
      setPhase('select');
    } finally {
      setAnalysisProgress(null);
      abortRef.current = null;
    }
  }

  async function handleApply() {
    if (!bundle || !selectedPlan || phase === 'applying') {
      return;
    }

    setPhase('applying');
    setError(null);
    try {
      await onApply(bundle, selectedPlan, photos);
      // Keep the generated plans so reopening the dialog lets the user choose
      // another one instead of paying for a fresh generation.
      setPhase('results');
      onClose();
    } catch (applyError) {
      setError(rawErrorMessage(applyError) || t('Unable to apply this AI plan.'));
      setPhase('results');
    }
  }

  function handleCancelGeneration() {
    abortRef.current?.abort();
    setPhase('select');
  }

  const errorReport = error ? describeAiError(error, t) : null;
  const statusReport = statusError ? describeAiError(statusError, t) : null;

  if (!open) {
    return null;
  }

  return (
    <div className="ai-dialog-overlay" role="presentation">
      <div
        ref={dialogRef}
        className="ai-dialog surface-popover"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-dialog-title"
        tabIndex={-1}
      >
        <header className="ai-dialog__header">
          <div>
            <p className="eyebrow">
              {t('AI arrangement')} <ExperimentalBadge />
              {buildId ? ` · v${buildId.slice(0, 8)}` : ''}
            </p>
            <h2 id="ai-dialog-title">{t('Pick photos, generate layout plans')}</h2>
          </div>
          <CloseIconButton
            disabled={phase === 'applying'}
            onClick={() => {
              if (phase === 'generating') {
                abortRef.current?.abort();
              }
              onClose();
            }}
          />
        </header>

        {statusReport ? (
          <div className="ai-dialog__body ai-dialog__body--message">
            <AiErrorReportView report={statusReport} t={t} />
          </div>
        ) : phase === 'generating' ? (
          <div className="ai-dialog__body ai-dialog__body--message">
            <div className="ai-waiting" role="status" aria-live="polite">
              <span className="ai-waiting__spinner" aria-hidden="true" />
              <h3>
                {analysisProgress
                  ? t('Analysing photos %s/%s')
                      .replace('%s', String(analysisProgress.done))
                      .replace('%s', String(analysisProgress.total))
                  : t('AI is analysing %s photos').replace('%s', String(photos.length))}
              </h3>
              <p>
                {analysisProgress
                  ? t('Building the local photo profiles once. They are cached for the next layout.')
                  : t('The AI is streaming its answer and usually takes 1–3 minutes. The interface pool switches and retries on its own; please keep this window open.')}
              </p>
              <span className="ai-waiting__elapsed">{t('Elapsed %s').replace('%s', formatElapsed(elapsedSeconds))}</span>
              <button type="button" className="button button--ghost button--small" onClick={handleCancelGeneration}>
                {t('Cancel generation')}
              </button>
            </div>
          </div>
        ) : phase === 'results' && bundle ? (
          <>
            <div className="ai-dialog__body ai-dialog__results">
              <div className="ai-results__intro">
                <div>
                  <p className="eyebrow">{t('AI plans')}</p>
                  <h3>{t('Choose one plan')}</h3>
                  <p className="panel-note">
                    {t('The selected plan replaces the current page sequence when you apply it. Your uploaded photos stay in the media library.')}
                  </p>
                </div>
                <span className="panel-tag">
                  {t('%s photos · %s plans')
                    .replace('%s', String(photos.length))
                    .replace('%s', String(bundle.plans.length))}
                </span>
              </div>
              <div className="ai-results__folio">
                <strong>{bundle.folioTitle || t('Untitled folio')}</strong>
                {bundle.folioSubtitle ? <span>{bundle.folioSubtitle}</span> : null}
                <span>
                  {bundle.issue || t('AI issue')} · {t('Corner radius %s px').replace('%s', String(bundle.frameRadius))}
                </span>
              </div>
              <div className="ai-style-switch">
                <span className="ai-style-switch__label">{t('Change style')}</span>
                <div className="ai-style-switch__options" role="radiogroup" aria-label={t('AI style')}>
                  {AI_STYLE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={preset.id === stylePresetId}
                      className={`ai-style-pill button--ai ${preset.id === stylePresetId ? 'is-active' : ''}`.trim()}
                      onClick={() => void regenerateWithStyle(preset.id)}
                    >
                      {t(preset.label)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ai-plan-grid">
                {bundle.plans.map((plan) => {
                  const isSelected = plan.id === selectedPlan?.id;
                  const sequence = plan.pages.map((page) => t(aiTemplateLabel(page.template))).join(', ');
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      className={`ai-plan-card ${isSelected ? 'is-selected' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedPlanId(plan.id)}
                    >
                      <span
                        className="ai-plan-card__pages"
                        role="img"
                        aria-label={t('Page sequence: %s').replace('%s', sequence)}
                      >
                        {plan.pages.map((page, pageIndex) => {
                          const pagePhotos = page.assetIndexes.map((index) => photos[index]).filter(Boolean);
                          const textOnly = pagePhotos.length === 0;
                          return (
                            <span
                              key={`${plan.id}-page-${pageIndex}`}
                              className={`ai-plan-mini ai-plan-mini--${page.template} magazine-page--theme-${page.theme}`}
                            >
                              {Array.from({ length: planPageCapacity(page.template) }).map((_, slotIndex) => {
                                const photo = pagePhotos[slotIndex];
                                const className = photo
                                  ? 'ai-plan-mini__slot'
                                  : textOnly
                                    ? 'ai-plan-mini__slot ai-plan-mini__slot--text'
                                    : 'ai-plan-mini__slot';
                                return (
                                  <span
                                    key={slotIndex}
                                    className={className}
                                    style={photo ? { backgroundImage: `url(${photo.previewUrl})` } : undefined}
                                  />
                                );
                              })}
                            </span>
                          );
                        })}
                      </span>
                      <span className="ai-plan-card__eyebrow">{plan.name}</span>
                      <strong>{plan.style || plan.summary}</strong>
                      <span className="ai-plan-card__summary">{plan.summary}</span>
                      <span className="ai-plan-card__stats">
                        {t('%s pages · %s photos').replace('%s', String(plan.pageCount)).replace('%s', String(plan.photoCount))}
                      </span>
                    </button>
                  );
                })}
              </div>
              {bundle.providerName ? (
                <p className="panel-note">
                  {t('Generated by %s').replace('%s', bundle.providerName)}
                </p>
              ) : null}
              {errorReport ? <AiErrorReportView report={errorReport} t={t} /> : null}
            </div>
            <footer className="ai-dialog__footer">
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => {
                  setPhase('select');
                  setBundle(null);
                  setError(null);
                }}
              >
                {t('Back to photos')}
              </button>
              <div className="ai-dialog__footer-actions">
                <button type="button" className="button button--ghost button--small" onClick={onClose}>
                  {t('Cancel')}
                </button>
                <button
                  type="button"
                  className="button button--primary button--small"
                  disabled={!selectedPlan}
                  onClick={() => void handleApply()}
                >
                  {t('Apply this plan')}
                </button>
              </div>
            </footer>
          </>
        ) : phase === 'applying' ? (
          <div className="ai-dialog__body ai-dialog__body--message">
            <div className="ai-waiting" role="status" aria-live="polite">
              <span className="ai-waiting__spinner" aria-hidden="true" />
              <h3>{t('Applying the plan and building pages')}</h3>
              <p>{t('Photos are already prepared. This usually takes only a few seconds.')}</p>
            </div>
          </div>
        ) : (
          <>
            <div className="ai-dialog__body ai-dialog__select">
              <section className="ai-photo-panel">
                <div className="ai-section-heading">
                  <div>
                    <p className="eyebrow">{t('Existing photos')}</p>
                    <h3>{t('Pick photos for AI to arrange')}</h3>
                  </div>
                  <div className="ai-photo-actions">
                    <span className="panel-tag">
                      {photos.length + selectedRemoteIds.size}/{maxPhotos}
                    </span>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={allAssets.length === 0 || photos.length >= maxPhotos}
                      onClick={() => void selectAllPhotos()}
                    >
                      {t('Select all')}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={photos.length === 0 && selectedRemoteIds.size === 0}
                      onClick={clearAllPhotos}
                    >
                      {t('Clear')}
                    </button>
                  </div>
                </div>

                {allAssets.length || localPhotos.length || unalbumPhotos.length ? (
                  <MarqueeGrid className="ai-library-grid" onMarquee={handleMarqueeSelect}>
                    {allAssets.map((asset) => {
                      const selected = selectedAssetIds.has(asset.id);
                      const disabled = !selected && photos.length >= maxPhotos;
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          data-marquee-id={asset.id}
                          className={`ai-library-item ${selected ? 'is-selected' : ''}`.trim()}
                          aria-pressed={selected}
                          disabled={disabled}
                          onClick={(event) => handleAssetTileClick(asset, event)}
                        >
                          <PhotoThumb
                            fill
                            src={getAssetSource(asset, 'thumb')}
                            fallbackSrc={getAssetThumbFallback(asset)}
                            alt={asset.name}
                            placeholder={asset.placeholder}
                          />
                          <span className="ai-library-item__name">{asset.name}</span>
                          {hasUsableAnalysis(asset.analysis) ? (
                            <span className="ai-library-item__tag">{t('Analyzed')}</span>
                          ) : null}
                          {selected ? <span className="ai-library-item__check" aria-hidden="true">✓</span> : null}
                        </button>
                      );
                    })}
                    {localPhotos.map((photo) => (
                      <button
                        key={photo.id}
                        type="button"
                        className="ai-library-item is-selected is-local"
                        aria-pressed="true"
                        onClick={() => removePhoto(photo.id)}
                      >
                        <PhotoThumb fill src={photo.previewUrl} alt={photo.name} />
                        <span className="ai-library-item__name">{photo.name}</span>
                        {uploadingFiles ? (
                          <span className="ai-library-item__status">{t('Uploading…')}</span>
                        ) : null}
                        <span className="ai-library-item__check" aria-hidden="true">✓</span>
                      </button>
                    ))}
                    {unalbumPhotos.map(({ photo, asset }) => {
                      const importing = importingUnalbumIds.has(photo.id);
                      const selected = selectedRemoteIds.has(photo.id);
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          data-marquee-id={`unalbum:${photo.id}`}
                          className={`ai-library-item ai-library-item--remote${selected ? ' is-selected' : ''}${
                            importing ? ' is-importing' : ''
                          }`}
                          title={photo.analysis?.description || asset.name}
                          aria-pressed={selected}
                          onClick={(event) => handleRemoteTileClick(photo, event)}
                        >
                          <PhotoThumb
                            fill
                            src={getAssetSource(asset, 'thumb')}
                            fallbackSrc={getAssetThumbFallback(asset)}
                            alt={asset.name}
                            placeholder={asset.placeholder}
                          />
                          <span className="ai-library-item__name">{asset.name}</span>
                          {importing ? (
                            <span className="ai-library-item__importing" role="status">
                              <span className="ai-library-item__spinner" aria-hidden="true" />
                              {t('Importing…')}
                            </span>
                          ) : null}
                          {selected ? <span className="ai-library-item__check" aria-hidden="true">✓</span> : null}
                        </button>
                      );
                    })}
                  </MarqueeGrid>
                ) : (
                  <div className="ai-library-empty">
                    <strong>{t('No photos yet')}</strong>
                    <p className="panel-note">{t('Upload from this device or import a URL to add the first photos.')}</p>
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
                <p className="panel-note ai-selection-hint">
                  {t('Drag across the photos to select a group, Shift-click to select a range, Ctrl/Cmd-click to add or remove one photo.')}
                </p>
                {analyzedSelectedCount ? (
                  <p className="panel-note ai-analysis-hint">
                    {t('%s selected photos already have a local profile and can be reused.')
                      .replace('%s', String(analyzedSelectedCount))}
                  </p>
                ) : null}
                <div className="ai-reanalyse-row">
                  <button
                    type="button"
                    className="button button--ghost button--small button--ai"
                    disabled={!photos.length || Boolean(analysisProgress)}
                    onClick={() => void handleReanalyseSelected()}
                  >
                    {analysisProgress
                      ? t('Analysing photos %s/%s')
                          .replace('%s', String(analysisProgress.done))
                          .replace('%s', String(analysisProgress.total))
                      : t('Re-analyse selected photos')}
                  </button>
                  <span className="panel-note">
                    {t('Clears the cached read of the selected photos and analyses them again.')}
                  </span>
                </div>
                <label className="ai-fast-mode">
                  <input
                    type="checkbox"
                    checked={fastMode}
                    onChange={(event) => {
                      const next = event.target.checked;
                      setFastMode(next);
                      try {
                        window.localStorage.setItem('finalfolio-ai-fast-mode', next ? '1' : '0');
                      } catch {
                        // Private mode can block storage; the in-memory choice still applies.
                      }
                    }}
                  />
                  <span>
                    <strong>{t('Pre-analyse and reuse')}</strong>
                    <small>
                      {t('Analyse each photo once, cache the profile locally, and skip re-sending analysed photos. The first run takes longer; later runs are faster.')}
                    </small>
                  </span>
                </label>

                <div className="ai-source-buttons">
                  <button
                    type="button"
                    className={`button button--ghost button--small ${sourcePanel === 'upload' ? 'is-active' : ''}`.trim()}
                    aria-expanded={sourcePanel === 'upload'}
                    onClick={() => setSourcePanel((current) => (current === 'upload' ? 'none' : 'upload'))}
                  >
                    {t('Upload from device')}
                  </button>
                  <button
                    type="button"
                    className={`button button--ghost button--small ${sourcePanel === 'url' ? 'is-active' : ''}`.trim()}
                    aria-expanded={sourcePanel === 'url'}
                    onClick={() => setSourcePanel((current) => (current === 'url' ? 'none' : 'url'))}
                  >
                    {t('Import from URL')}
                  </button>
                </div>

                {sourcePanel === 'upload' ? (
                  <div ref={(node) => { sourcePanelRef.current = node; }} className="ai-source-panel">
                    <div
                      className={`ai-dropzone ${dragging ? 'is-dragging' : ''}`}
                      onDragOver={(event) => {
                        event.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDragging(false);
                        void addFiles(event.dataTransfer.files);
                      }}
                      onClick={() => fileInputRef.current?.click()}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          fileInputRef.current?.click();
                        }
                      }}
                    >
                      <strong>
                        {uploadingFiles
                          ? t('Uploading photos… %s/%s')
                              .replace('%s', String(Math.min(uploadCompleted + 1, Math.max(uploadTotal, 1))))
                              .replace('%s', String(Math.max(uploadTotal, 1)))
                          : readingFiles
                            ? t('Reading photos…')
                            : t('Drop photos here or choose files')}
                      </strong>
                      <span>{t('JPEG, PNG, WebP, GIF or AVIF. Up to %s photos.').replace('%s', String(maxPhotos))}</span>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                      multiple
                      hidden
                      aria-label={t('Photos')}
                      onChange={(event) => {
                        if (event.currentTarget.files) {
                          void addFiles(event.currentTarget.files);
                        }
                        event.currentTarget.value = '';
                      }}
                    />
                    {uploadingFiles ? (
                      <div
                        className="ai-upload-progress"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={uploadProgressPercent}
                      >
                        <div className="ai-upload-progress__track">
                          <span className="ai-upload-progress__bar" style={{ width: `${uploadProgressPercent}%` }} />
                        </div>
                        <span className="ai-upload-progress__label">
                          {t('Uploading photos… %s/%s')
                            .replace('%s', String(Math.min(uploadDoneCount + 1, uploadTotalCount)))
                            .replace('%s', String(uploadTotalCount))}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {sourcePanel === 'url' ? (
                  <form
                    ref={(node) => { sourcePanelRef.current = node; }}
                    className="ai-url-import"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleImportUrl();
                    }}
                  >
                    <label className="field">
                      <span>{t('Image URLs')}</span>
                      <textarea
                        rows={3}
                        value={importUrlValue}
                        placeholder={t('One image URL per line')}
                        onChange={(event) => setImportUrlValue(event.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="button button--primary button--small"
                      disabled={!importUrlValue.trim() || importBusy}
                    >
                      {importBusy ? t('Importing…') : t('Import URL')}
                    </button>
                  </form>
                ) : null}

                {importError ? (
                  <p className="ai-dialog__error" role="alert">
                    {importError}
                  </p>
                ) : null}

              </section>

              <section className="ai-prompt-panel">
                <div className="ai-section-heading">
                  <div>
                    <p className="eyebrow">{t('Style')}</p>
                    <h3>{t('Choose a direction for AI')}</h3>
                  </div>
                </div>
                <div className="ai-style-grid" role="radiogroup" aria-label={t('AI style')}>
                  {AI_STYLE_PRESETS.map((preset) => {
                    const active = preset.id === stylePresetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`ai-style-card ${active ? 'is-selected' : ''}`.trim()}
                        onClick={() => setStylePresetId(preset.id)}
                      >
                        <strong>{t(preset.label)}</strong>
                        <span>{t(preset.description)}</span>
                      </button>
                    );
                  })}
                </div>
                {hasExistingLayout ? (
                  <div className="ai-adjust">
                    <div className="ai-adjust__row" role="radiogroup" aria-label={t('Start from')}>
                      <span className="ai-adjust__label">{t('Start from')}</span>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={adjustMode === 'adjust'}
                        className={`ai-style-pill${adjustMode === 'adjust' ? ' is-active' : ''}`}
                        onClick={() => setAdjustMode('adjust')}
                      >
                        {t('The existing layout')}
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={adjustMode === 'rebuild'}
                        className={`ai-style-pill${adjustMode === 'rebuild' ? ' is-active' : ''}`}
                        onClick={() => setAdjustMode('rebuild')}
                      >
                        {t('The selected photos')}
                      </button>
                    </div>
                    {adjustMode === 'adjust' ? (
                      <>
                        <div className="ai-adjust__row" role="group" aria-label={t('Adjust')}>
                          <span className="ai-adjust__label">{t('Adjust')}</span>
                          {ADJUST_SCOPE_OPTIONS.map((option) => {
                            const active = adjustScope.includes(option.id);
                            return (
                              <button
                                key={option.id}
                                type="button"
                                aria-pressed={active}
                                className={`ai-style-pill${active ? ' is-active' : ''}`}
                                onClick={() =>
                                  setAdjustScope((current) => {
                                    if (!current.includes(option.id)) {
                                      return [...current, option.id];
                                    }
                                    // Keep one scope ticked: an empty selection
                                    // would mean "change nothing at all".
                                    return current.length > 1
                                      ? current.filter((entry) => entry !== option.id)
                                      : current;
                                  })
                                }
                              >
                                {t(option.label)}
                              </button>
                            );
                          })}
                        </div>
                        <p className="ai-adjust__hint">
                          {t('AI keeps your pages and only changes what you tick.')}
                        </p>
                      </>
                    ) : null}
                  </div>
                ) : null}
                <label className="field">
                  <span>{t('Your notes (optional)')}</span>
                  <textarea
                    rows={4}
                    value={ideas}
                    placeholder={t('For example: people-focused, cool tones, fewer words, 6–8 pages.')}
                    onChange={(event) => setIdeas(event.target.value)}
                  />
                </label>
                <div className="ai-quota">
                  {status ? (
                    <>
                      <span>
                        {status.remaining.daily === null
                          ? t('Daily limit: unlimited')
                          : t('Daily remaining: %s').replace('%s', String(status.remaining.daily))}
                      </span>
                      <span>
                        {status.remaining.total === null
                          ? t('Total limit: unlimited')
                          : t('Total remaining: %s').replace('%s', String(status.remaining.total))}
                      </span>
                    </>
                  ) : (
                    <span>{t('Loading AI settings…')}</span>
                  )}
                </div>
                {!status?.enabled && status ? (
                  <p className="ai-dialog__error">{t('AI arrangement is currently disabled by the administrator.')}</p>
                ) : null}
                {quotaExhausted ? (
                  <p className="ai-dialog__error">{t('You have no AI arrangement uses left right now.')}</p>
                ) : null}
                {errorReport ? <AiErrorReportView report={errorReport} t={t} /> : null}
              </section>
            </div>
            <footer className="ai-dialog__footer">
              {!photos.length ||
              !status?.enabled ||
              quotaExhausted ||
              readingFiles ||
              uploadingFiles ||
              pendingRemoteImports > 0 ? (
                <p className="panel-note ai-dialog__footer-note">
                  {!status?.enabled
                    ? t('AI arrangement is turned off for this account.')
                    : quotaExhausted
                      ? t('This account has no AI arrangements left.')
                      : pendingRemoteImports > 0 || readingFiles || uploadingFiles
                        ? t('Waiting for the selected photos to finish…')
                        : t('Select at least one photo to generate plans.')}
                </p>
              ) : null}
              <div className="ai-dialog__footer-actions">
                <button type="button" className="button button--ghost button--small" onClick={onClose}>
                  {t('Cancel')}
                </button>
                <button
                  type="button"
                  className="button button--primary button--small button--ai"
                  disabled={
                    !photos.length ||
                    !status?.enabled ||
                    quotaExhausted ||
                    readingFiles ||
                    uploadingFiles ||
                    pendingRemoteImports > 0
                  }
                  onClick={() => void handleGenerate()}
                >
                  {pendingRemoteImports > 0 ? t('Importing…') : t('Generate plans')}
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
