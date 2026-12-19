import { countLabel, useT } from '../i18n';
import { CSSProperties, Fragment, lazy, Suspense, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { MagazinePreview } from '../components/MagazinePreview';
import { TemplateIssuePreview } from '../components/TemplateIssuePreview';
import { LayoutThumbnail } from '../components/LayoutThumbnail';
import { AccountUploadListItem, importAssetFromUrl, importUnalbumPhotos, type UnalbumPhoto } from '../editor/api';
import { getConfirmationMessage } from '../editor/confirmations';
import { formatDateTime } from '../editor/dateFormat';
import { getAssetSource } from '../editor/assetResources';
import { buildProjectFontVars, preloadProjectFonts } from '../editor/fonts';
import { DRAFT_ONLY_MESSAGE } from './editor/projectLifecycle';
import { customTemplateFromPageElement } from '../editor/layoutFromPage';
import {
  cloneCustomTemplateDefinition,
  countImageSlots,
  createCustomTemplateDefinition,
  createDefaultProject,
  defaultTemplatePackId,
  getPageSlotOrder,
  getTemplateLabel,
  pageThemeMeta,
  pageThemeOrder,
  pageStarters,
  templateUsesBody,
  templateUsesDeck,
  templateUsesKicker,
  templatePacks,
  templateMeta,
  TemplatePackId,
} from '../editor/demoData';
import {
  PROJECT_ASSET_LIMIT,
  PROJECT_PAGE_LIMIT,
} from '../editor/limits';
import { applyAiPlanToProject, type AiPlan, type AiPlanBundle } from '../editor/aiPlans';
import { setAiFeaturesEnabled, subscribeAiProfiles } from '../editor/aiPreAnalysis';
import { customTemplatesEqual, type CustomLayoutRecord } from '../editor/customLayouts';
import { buildExportAdvisories } from '../editor/export';
import { hasStoredDraftProject, readDraftProject } from '../editor/storage';
import type { UrlImportResult } from '../editor/urlImport';
import {
  Asset,
  CustomTemplateDefinition,
  ExportSettings,
  PageData,
  ProjectRecord,
  ProjectState,
  TemplateId,
} from '../editor/types';
import { getGovernedTemplateIds, getGovernedTemplatePackIds } from '../product/governance';
import { buildTermsPath } from '../legal/terms';
import { useSession } from '../session';
import { useDelayedVisibility } from '../useDelayedVisibility';
import { createEditorAssetActions } from './editor/assetActions';
import { assignAssetToProject } from './editor/assetOperations';
import { EditorContentSidebar } from './editor/EditorContentSidebar';
import { EditorExportCenter } from './editor/EditorExportCenter';
import { EditorOperationsSidebar } from './editor/EditorOperationsSidebar';
import { EditorProjectPrimaryPanel } from './editor/EditorProjectPrimaryPanel';
import { EditorLoadingState, EditorLockedState, EditorUnavailableState } from './editor/EditorShellStates';
import type { AiPhoto } from './editor/AiArrangeDialog';

// The AI dialog is heavy and most edits never open it; load its chunk on first
// use and keep the mounted instance afterwards so generated plans survive a
// close/reopen cycle.
const AiArrangeDialog = lazy(() =>
  import('./editor/AiArrangeDialog').then((module) => ({ default: module.AiArrangeDialog })),
);
import { useUnalbumStatus } from '../editor/useUnalbumStatus';
import { unalbumPhotoToAsset, useUnalbumPhotos } from '../editor/useUnalbumPhotos';
import { LayoutEditorDialog } from './editor/LayoutEditorDialog';
import { createEditorExportActions } from './editor/exportFlow';
import { createEditorProjectShellActions } from './editor/projectActions';
import { createEditorPageActions } from './editor/pageActions';
import { createEditorDesignActions } from './editor/designActions';
import { createEditorProjectPersistenceActions } from './editor/projectPersistence';
import { createIdleUploadState, type UploadState } from './editor/uploadState';
import {
  createAssetFromOwnedUpload,
  createEditorUploadActions,
  isGuestDraftUploadAsset,
  isServerBackedUploadAsset,
} from './editor/uploadOperations';
import { GuidedStudio, hasStoredGuidedDraft } from './editor/guided/GuidedStudio';
import { createEditorTemplateActions } from './editor/templateOperations';
import { useEditorExportState } from './editor/useEditorExportState';
import { useEditorProjectLifecycle } from './editor/useEditorProjectLifecycle';
import { useEditorProjectState } from './editor/useEditorProjectState';
import { useEditorTemplateState } from './editor/useEditorTemplateState';
import { useEditorAssetLifecycle } from './editor/useEditorAssetLifecycle';
import { useEditorPreviewScale } from './editor/useEditorPreviewScale';
import { useCustomLayoutLibrary } from './editor/useCustomLayoutLibrary';
import { useEditorUiState } from './editor/useEditorUiState';
import { PanelCollapseToggle } from '../ui/PanelCollapseToggle';
import { CloseIconButton } from '../ui/CloseIconButton';
import { confirmAction } from '../ui/confirm';
import { useModalFocus } from '../ui/useModalFocus';
import { useOnlineStatus } from '../ui/useOnlineStatus';
import { MenuButton } from '../ui/MenuButton';

type LoadState = 'loading' | 'ready' | 'error';
type SaveState = 'draft' | 'dirty' | 'saving' | 'saved' | 'error';
type AssetPlacement = {
  pageId: string;
  pageIndex: number;
  pageTitle: string;
  slot: string;
};
type PrintState =
  | { phase: 'idle' }
  | { phase: 'preparing'; totalAssets: number; completedAssets: number; originalBytes: number; optimizedBytes: number };
const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: 'pdf',
  pageSize: 'a4',
  quality: 'standard',
  jpgMode: 'separate',
};
function createPageId() {
  return `page-${crypto.randomUUID()}`;
}

/**
 * `/editor` opens on the guided studio unless the user explicitly chose the
 * classic template-first editor on this browser.
 */
const EDITOR_ENTRY_STORAGE_KEY = 'finalfolio-editor-entry';

function readEditorEntryPreference(): 'classic' | 'guided' {
  try {
    return window.localStorage.getItem(EDITOR_ENTRY_STORAGE_KEY) === 'classic' ? 'classic' : 'guided';
  } catch {
    return 'guided';
  }
}

function writeEditorEntryPreference(value: 'classic' | 'guided') {
  try {
    window.localStorage.setItem(EDITOR_ENTRY_STORAGE_KEY, value);
  } catch {
    // Private mode: the choice simply does not persist.
  }
}

/** Viewport position for the per-page colour popover, anchored to its dot. */
function computeColorPickerAnchor(rect: DOMRect) {
  const width = Math.min(188, window.innerWidth - 24);
  const left = Math.min(Math.max(12, rect.right - width), window.innerWidth - width - 12);
  const estimatedHeight = 210;
  const top =
    rect.bottom + 6 + estimatedHeight > window.innerHeight
      ? Math.max(12, rect.top - estimatedHeight - 6)
      : rect.bottom + 6;
  return { left, top };
}

function getInitialSlot(page?: PageData) {
  return page ? (getPageSlotOrder(page)[0] ?? null) : null;
}

function formatSavedAt(timestamp?: string) {
  if (!timestamp) {
    return 'Saved on the server.';
  }

  return 'Saved %s.'.replace('%s', formatDateTime(timestamp));
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

function getAssetOrientation(asset: Asset) {
  if (!asset.width || !asset.height) {
    return 'unknown';
  }

  if (asset.width > asset.height) {
    return 'landscape';
  }

  if (asset.height > asset.width) {
    return 'portrait';
  }

  return 'square';
}

export function EditorPage() {
  const t = useT();
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId: string }>();
  const { user: session, ready: authReady, refreshFailed: authRefreshFailed } = useSession();
  const initialDraftRef = useRef<ProjectState | null>(null);
  if (!projectId && initialDraftRef.current === null) {
    initialDraftRef.current = readDraftProject();
  }
  const initialDraft = initialDraftRef.current ?? createDefaultProject();
  const initialDraftRequiresRestore = !projectId && initialDraft.assets.some((asset) => isGuestDraftUploadAsset(asset));
  const initialProject = projectId ? createDefaultProject() : initialDraft;
  const [projectRecord, setProjectRecord] = useState<ProjectRecord | null>(null);
  const [loadState, setLoadState] = useState<LoadState>(projectId || initialDraftRequiresRestore ? 'loading' : 'ready');
  const isOnline = useOnlineStatus();
  const [saveState, setSaveState] = useState<SaveState>(projectId ? 'saving' : 'draft');
  const [message, setMessage] = useState<string | null>(null);
  const {
    canRedo,
    canUndo,
    currentCrop,
    customTemplateDraft,
    getProject,
    project,
    redo,
    resetHistory,
    selectedPage,
    selectedPageId,
    selectedPageIndex,
    selectedSlot,
    selectPage,
    setCustomTemplateDraft,
    setProject,
    setSelectedPageId,
    setSelectedSlot,
    setTemplateChoice,
    setThemeChoice,
    templateChoice,
    themeChoice,
    undo,
    updateProject,
    updateSelectedCrop,
    updateSelectedPage,
    updateSlotCrop,
  } = useEditorProjectState({
    initialProject,
    getInitialSlot,
    projectRecord,
    saveState,
    setSaveState,
    setMessage,
  });
  const [layoutSlotFilter, setLayoutSlotFilter] = useState(0);
  const [layoutDialogOpen, setLayoutDialogOpen] = useState(false);
  const [templatePacksOpen, setTemplatePacksOpen] = useState(false);
  const layoutDialogRef = useRef<HTMLDivElement | null>(null);
  const templatePacksDialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(layoutDialogRef, { active: layoutDialogOpen });
  useModalFocus(templatePacksDialogRef, { active: templatePacksOpen });

  useEffect(() => {
    if (!layoutDialogOpen && !templatePacksOpen) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLayoutDialogOpen(false);
        setTemplatePacksOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [layoutDialogOpen, templatePacksOpen]);

  const {
    activeCustomLayout,
    activeCustomLayoutId,
    customLayouts,
    deleteCustomLayoutById,
    selectBuiltinLayout,
    selectCustomLayout,
    upsertCustomLayout,
  } = useCustomLayoutLibrary({
    selectedPage,
    selectedPageId,
    templateChoice,
    setCustomTemplateDraft,
    setTemplateChoice,
    setMessage,
  });

  const [uploadState, setUploadState] = useState<UploadState>(() => createIdleUploadState());
  // Files that failed their upload, kept so the library can offer one retry
  // instead of losing them when the progress panel closes.
  const [failedUploads, setFailedUploads] = useState<File[]>([]);
  const [printState, setPrintState] = useState<PrintState>({ phase: 'idle' });
  const {
    applyAccountExportSettings,
    applyDefaultExportSettings,
    exportBusy,
    exportCaptureActive,
    exportCenterOpen,
    exportDialogState,
    exportPreflightIssues,
    exportSettings,
    setExportBusy,
    setExportCaptureActive,
    setExportCenterOpen,
    setExportDialogMessage,
    setExportPreflightIssues,
    updateExportSettings,
  } = useEditorExportState({
    defaultExportSettings: DEFAULT_EXPORT_SETTINGS,
    printPreparing: printState.phase === 'preparing',
    project,
  });
  const [printAssetsById, setPrintAssetsById] = useState<Record<string, Asset> | null>(null);
  const {
    accountPreferences,
    setTemplateActionBusyId,
    setTemplateComposerOpen,
    setTemplatePreserveCopy,
    setTemplateSaveBusy,
    setTemplateSaveDescription,
    setTemplateSaveKind,
    setTemplateSaveName,
    setUserTemplates,
    templateActionBusyId,
    templateComposerOpen,
    templateGovernance,
    templateLibraryBusy,
    templatePreserveCopy,
    templateSaveBusy,
    templateSaveDescription,
    templateSaveKind,
    templateSaveName,
    toggleTemplateComposer,
    userTemplates,
  } = useEditorTemplateState({
    authReady,
    session,
    project,
    defaultExportSettings: DEFAULT_EXPORT_SETTINGS,
    applyAccountExportSettings,
    applyDefaultExportSettings,
  });
  const [projectActionBusy, setProjectActionBusy] = useState<'duplicate' | 'archive' | 'unarchive' | null>(null);
  const [ownedUploads, setOwnedUploads] = useState<AccountUploadListItem[]>([]);
  // Deleting an owned upload is authoritative: remember the deleted ids so a
  // slower in-flight library refresh cannot resurrect a just-deleted photo.
  const deletedOwnedAssetIdsRef = useRef<Set<string>>(new Set());
  const syncOwnedUploads = useCallback(
    (value: SetStateAction<AccountUploadListItem[]>) => {
      setOwnedUploads((current) => {
        const next = typeof value === 'function' ? value(current) : value;
        const deleted = deletedOwnedAssetIdsRef.current;
        return deleted.size ? next.filter((upload) => !deleted.has(upload.assetId)) : next;
      });
    },
    [],
  );
  const [guestUploadTransferBusy, setGuestUploadTransferBusy] = useState(false);
  const [assetDeleteBusy, setAssetDeleteBusy] = useState(false);
  const [assetDeleteTargetId, setAssetDeleteTargetId] = useState<string | null>(null);
  const [assetRetryTargetId, setAssetRetryTargetId] = useState<string | null>(null);
  const [saveConflict, setSaveConflict] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const shareRetryRef = useRef<(() => Promise<void>) | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [shareCopyState, setShareCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [aiDialogOpen, setAiDialogOpen] = useState(false);
  const [aiDialogMounted, setAiDialogMounted] = useState(false);
  // Decide the first paint before the effect runs: a fresh draft with the
  // photo-first preference must open the guided studio immediately, not after
  // the editor has already flashed on screen.
  const [startsInGuidedStudio] = useState(
    () =>
      hasStoredGuidedDraft(projectId ?? 'new') ||
      (!projectId && !hasStoredDraftProject() && readEditorEntryPreference() !== 'classic'),
  );
  const [guidedOpen, setGuidedOpen] = useState(startsInGuidedStudio);
  const [guidedMounted, setGuidedMounted] = useState(startsInGuidedStudio);
  // A truly new draft (no saved local draft, no project) is what the photo-first
  // entry is for; returning editors keep the classic flow.
  const [freshDraft] = useState(() => !projectId && !hasStoredDraftProject());
  const unalbumStatus = useUnalbumStatus(session?.id);
  const unalbumPhotos = useUnalbumPhotos(unalbumStatus?.configured === true && unalbumStatus?.bound === true);
  const unalbumImportPromisesRef = useRef(new Map<string, Promise<Asset | null>>());
  const pendingUnalbumSlotsRef = useRef(new Map<string, string>());
  const [pendingUnalbumPlacements, setPendingUnalbumPlacements] = useState<
    Array<{ photoId: string; pageId: string; slot: string; asset: Asset }>
  >([]);
  const [layoutEditor, setLayoutEditor] = useState<{
    mode: 'new' | 'edit';
    layoutId: string | null;
    template: CustomTemplateDefinition;
    name: string;
  } | null>(null);
  const [colorPickerPageId, setColorPickerPageId] = useState<string | null>(null);
  const [colorPickerAnchor, setColorPickerAnchor] = useState<{ left: number; top: number } | null>(null);
  const colorPickerButtonRef = useRef<HTMLElement | null>(null);
  const [draggedPageId, setDraggedPageId] = useState<string | null>(null);
  const pendingUploadSlotRef = useRef<string | null>(null);
  const quickUploadInputRef = useRef<HTMLInputElement | null>(null);
  const assetCountRef = useRef(0);
  const [dragOverPageId, setDragOverPageId] = useState<string | null>(null);
  const [pageDropIndex, setPageDropIndex] = useState<number | null>(null);
  // The drop handler must see the latest index synchronously, before React
  // re-renders from the dragover state update.
  const pageDropIndexRef = useRef<number | null>(null);
  const [importUrlBusy, setImportUrlBusy] = useState(false);
  const lastSavedSnapshotRef = useRef('');
  const printAssetFingerprintRef = useRef('');
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const sheetProbeRef = useRef<HTMLDivElement | null>(null);
  const printStackRef = useRef<HTMLElement | null>(null);
  const printPageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const editorStageRef = useRef<HTMLElement | null>(null);
  const previewScale = useEditorPreviewScale({
    loadState,
    canvasRef,
    sheetProbeRef,
  });

  useEffect(() => {
    resetHistory();
  }, [projectId, resetHistory]);

  const signedIn = Boolean(session);
  useEffect(() => {
    setAiFeaturesEnabled(signedIn);
  }, [signedIn]);

  // A finished photo profile is written to the asset record as well as the
  // local cache, so the description travels with the saved folio.
  useEffect(
    () =>
      subscribeAiProfiles((asset, profile) => {
        setProject((current) => {
          let changed = false;
          const assets = current.assets.map((entry) => {
            if (entry.id !== asset.id || entry.analysis?.description === profile.description) {
              return entry;
            }
            changed = true;
            return {
              ...entry,
              analysis: {
                description: profile.description,
                tags: profile.tags,
                source: 'ai-analysis',
                ...(profile.analyzedAt ? { analyzedAt: profile.analyzedAt } : {}),
              },
            };
          });
          return changed ? { ...current, assets } : current;
        });
      }),
    [setProject],
  );

  useEffect(() => {
    if (!authReady || !session?.needsTermsAcceptance) {
      return;
    }

    navigate(buildTermsPath(`${window.location.pathname}${window.location.search}${window.location.hash}`), { replace: true });
  }, [authReady, navigate, session?.needsTermsAcceptance]);


  const assetsById = useMemo<Record<string, Asset>>(
    () => Object.fromEntries(project.assets.map((asset) => [asset.id, asset])),
    [project.assets],
  );
  const ownedLibraryAssets = useMemo(() => ownedUploads.map(createAssetFromOwnedUpload), [ownedUploads]);
  const assetUsageCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    project.pages.forEach((page) => {
      Object.values(page.slots).forEach((assetId) => {
        if (!assetId) {
          return;
        }

        counts[assetId] = (counts[assetId] ?? 0) + 1;
      });
    });
    return counts;
  }, [project.pages]);
  const assetPlacementsById = useMemo<Record<string, AssetPlacement[]>>(() => {
    const placements: Record<string, AssetPlacement[]> = {};

    project.pages.forEach((page, pageIndex) => {
      Object.entries(page.slots).forEach(([slot, assetId]) => {
        if (!assetId) {
          return;
        }

        if (!placements[assetId]) {
          placements[assetId] = [];
        }

        placements[assetId].push({
          pageId: page.id,
          pageIndex,
          pageTitle: page.title,
          slot,
        });
      });
    });

    return placements;
  }, [project.pages]);
  const selectedAsset = selectedSlot && selectedPage?.slots[selectedSlot] ? assetsById[selectedPage.slots[selectedSlot] as string] : null;
  const colorPickerPage = project.pages.find((entry) => entry.id === colorPickerPageId) ?? null;
  const selectedAssetPlacements = selectedAsset ? assetPlacementsById[selectedAsset.id] ?? [] : [];
  const placedAssetCount = Object.keys(assetUsageCounts).length;
  const unusedAssetCount = Math.max(project.assets.length - placedAssetCount, 0);
  const libraryAssetsById = useMemo<Record<string, Asset>>(() => {
    const merged = new Map<string, Asset>();

    ownedLibraryAssets.forEach((asset) => {
      merged.set(asset.id, asset);
    });

    project.assets.forEach((asset) => {
      const existing = merged.get(asset.id);
      if (!existing) {
        merged.set(asset.id, asset);
        return;
      }

      merged.set(asset.id, {
        ...existing,
        ...asset,
        note: asset.note || existing.note,
        variants: {
          original: asset.variants?.original ?? existing.variants?.original,
          preview: asset.variants?.preview ?? existing.variants?.preview ?? null,
          thumb: asset.variants?.thumb ?? existing.variants?.thumb ?? null,
        },
        delivery: asset.delivery ?? existing.delivery,
        lastUsedAt: asset.lastUsedAt ?? existing.lastUsedAt ?? null,
      });
    });

    return Object.fromEntries(merged);
  }, [ownedLibraryAssets, project.assets]);
  const libraryAssetIdsInOrder = useMemo(() => {
    const orderedIds: string[] = [];
    const seenIds = new Set<string>();

    // Keep the gallery order stable: account-library order first, then any
    // project-only assets. Using the photo must never move it to the top.
    [...ownedUploads.map((upload) => upload.assetId), ...project.assets.map((asset) => asset.id)].forEach((assetId) => {
      if (seenIds.has(assetId)) {
        return;
      }

      seenIds.add(assetId);
      orderedIds.push(assetId);
    });

    return orderedIds;
  }, [ownedUploads, project.assets]);
  const libraryAssets = useMemo(
    () => libraryAssetIdsInOrder.map((assetId) => libraryAssetsById[assetId]).filter((asset): asset is Asset => Boolean(asset)),
    [libraryAssetIdsInOrder, libraryAssetsById],
  );
  const projectAssetIds = useMemo(() => new Set(project.assets.map((asset) => asset.id)), [project.assets]);
  const usedAssets = useMemo(
    () => project.assets.filter((asset) => (assetUsageCounts[asset.id] ?? 0) > 0),
    [assetUsageCounts, project.assets],
  );
  const exportAdvisories = useMemo(() => buildExportAdvisories(exportSettings), [exportSettings]);
  /** The current layout, handed to AI arrangement so it adjusts pages instead of replacing them. */
  const aiExistingPages = useMemo(
    () => project.pages.map((page) => ({ id: page.id, template: page.template, slots: page.slots })),
    [project.pages],
  );
  const usedAssetFingerprint = useMemo(
    () => usedAssets.map((asset) => `${asset.id}:${getAssetSource(asset, 'original')}:${asset.delivery?.state ?? 'local'}`).sort().join('|'),
    [usedAssets],
  );
  const serverBackedAssetFingerprint = useMemo(
    () => project.assets.filter(isServerBackedUploadAsset).map((asset) => asset.id).sort().join('|'),
    [project.assets],
  );
  useEffect(() => {
    preloadProjectFonts(project.fonts);
  }, [project.fonts]);

  const previewStyle = useMemo(
    () =>
      ({
        '--page-scale': previewScale,
        ...buildProjectFontVars(project.fonts),
      }) as CSSProperties,
    [previewScale, project.fonts],
  );

  const visibleTemplateIds = useMemo(
    () => getGovernedTemplateIds(templateGovernance, selectedPage?.template ?? null),
    [selectedPage?.template, templateGovernance],
  );
  // Custom layouts are ordinary templates: they sit in the same picker grid.
  // Four familiar built-ins and two saved layouts stay visible; the rest fold
  // behind one control so the panel does not become a long wall of cards.
  const layoutPickerEntries = useMemo(() => {
    const builtIns = visibleTemplateIds
      .filter((templateId) => templateId !== 'custom')
      .map((templateId) => ({ kind: 'builtin' as const, templateId, key: `builtin:${templateId}` }));
    const custom = customLayouts.map((layout) => ({
      kind: 'custom' as const,
      layout,
      key: `custom:${layout.id}`,
    }));
    const entries = [...builtIns, ...custom];
    // Photo count is the one hard constraint on a layout, so the picker can be
    // narrowed to "fits 2 photos" without reading nine thumbnails.
    return layoutSlotFilter
      ? entries.filter((entry) =>
          entry.kind === 'builtin'
            ? (templateMeta[entry.templateId]?.slots.length ?? 0) === layoutSlotFilter
            : entry.layout.template.frames.length === layoutSlotFilter,
        )
      : entries;
  }, [customLayouts, visibleTemplateIds, layoutSlotFilter]);
  const visibleTemplatePackIds = useMemo(() => getGovernedTemplatePackIds(templateGovernance), [templateGovernance]);
  const uploadBusy = uploadState.phase !== 'idle';
  const assetMutationBusy = assetDeleteBusy || Boolean(assetRetryTargetId);
  const libraryBusy = assetMutationBusy;
  const printBusy = printState.phase === 'preparing';
  const hasGuestUploadAssets = project.assets.some(isGuestDraftUploadAsset);
  const hasPendingProjectUploads = project.assets.some((asset) => asset.delivery?.state === 'pending');
  const guestDraftAssetFingerprint = useMemo(
    () => project.assets.filter(isGuestDraftUploadAsset).map((asset) => asset.id).sort().join('|'),
    [project.assets],
  );
  const canUploadAssets = true;
  const legacyProjectReadOnly = Boolean(projectRecord && !projectRecord.ownerUserId && session?.role !== 'admin');
  const saveNeedsSession = !projectRecord || Boolean(projectRecord?.ownerUserId) || legacyProjectReadOnly;
  const canSaveProject = !hasGuestUploadAssets && !legacyProjectReadOnly && (!saveNeedsSession || Boolean(session));
  const currentUploadFraction =
    uploadState.phase === 'uploading' && uploadState.currentFileTotalBytes > 0
      ? uploadState.currentFileLoadedBytes / uploadState.currentFileTotalBytes
      : 0;
  const uploadProgressPercent = Math.round(
    ((uploadState.completedFiles + currentUploadFraction) / Math.max(uploadState.totalFiles, 1)) * 100,
  );
  const uploadProgressLabel = uploadBusy ? `Photo ${Math.max(uploadState.currentFileIndex, 1)}/${Math.max(uploadState.totalFiles, 1)}` : t('Upload');
  const uploadProgressDetail =
    uploadState.phase === 'preparing'
      ? `Optimizing ${uploadState.currentFileName} before ${session ? 'upload' : t('adding it locally')}.`
      : uploadState.phase === 'uploading'
        ? session
          ? `${uploadState.currentFileName} · ${formatBytes(uploadState.currentFileLoadedBytes)} of ${formatBytes(
              uploadState.currentFileTotalBytes,
            )} sent.`
          : `${uploadState.currentFileName} · finalizing for this local draft.`
        : null;

  useEditorAssetLifecycle({
    authReady,
    authRefreshFailed,
    guestDraftAssetFingerprint,
    guestUploadTransferBusy,
    hasPendingProjectUploads,
    loadState,
    printAssetFingerprintRef,
    project,
    projectRecord,
    serverBackedAssetFingerprint,
    session,
    setGuestUploadTransferBusy,
    setMessage,
    setOwnedUploads: syncOwnedUploads,
    setPrintAssetsById,
    setProject,
    setUploadState,
    uploadBusy,
    usedAssetFingerprint,
  });


  const {
    clearTemplateHoverPreview,
    commitZoomInputValue,
    handleCropMetricsChange,
    handleZoomInputChange,
    nudgeSelectedCrop,
    nudgeSelectedScale,
    openTemplateHoverPreview,
    resetZoomInputValue,
    selectedCropMetrics,
    templateHoverPreview,
    zoomInputValue,
  } = useEditorUiState({
    selectedPageId: selectedPage?.id,
    selectedSlot,
    currentCrop,
    updateSelectedCrop,
  });

  const {
    applyTheme,
    updateFrameRadius,
  } = createEditorDesignActions({
    updateProject,
    updateSelectedPage,
    setCustomTemplateDraft,
    setMessage,
  });

  // The persistence factory closes over the current project/session. Keeping the newest
  // instance in a ref lets us expose a stable saveProject function, which the autosave
  // effect depends on. Without this the 1.2s debounce restarts on every render and the
  // save never fires while the editor is busy re-rendering.
  const persistenceActionsRef = useRef<ReturnType<typeof createEditorProjectPersistenceActions> | null>(null);
  persistenceActionsRef.current = createEditorProjectPersistenceActions({
    session,
    project,
    projectRecord,
    ownedUploads,
    getCurrentProject: getProject,
    onConflict: setSaveConflict,
    onProjectMissing: (message) => {
      setProjectRecord(null);
      setLoadState('error');
      setSaveState('error');
      setLoadError(message);
      setMessage(null);
    },
    onSaveSuccess: () => setSaveConflict(null),
    getInitialSlot,
    lastSavedSnapshotRef,
    setProject,
    setProjectRecord,
    setSelectedPageId,
    setSelectedSlot,
    setTemplateChoice,
    setThemeChoice,
    setCustomTemplateDraft,
    setLoadState,
    setSaveState,
    setLoadError,
    setMessage,
    setCopyState,
    setShareBusy,
    setShareCopyState,
    navigate,
    formatSavedAt,
  });
  const persistenceActions = persistenceActionsRef.current;
  const {
    applyServerProjectRecord,
    handleCopyPublicShareLink,
    handleDisableProjectShare,
  } = persistenceActions;
  const saveProjectRef = useRef(persistenceActions.saveProject);
  saveProjectRef.current = persistenceActions.saveProject;
  const saveProject = useCallback(
    (options: { manual: boolean; share?: boolean; rotateShare?: boolean }) =>
      saveProjectRef.current(options),
    [],
  );
  const initialProjectSnapshotRef = useRef(JSON.stringify(initialProject));
  // A local draft has no server record, so editing it never flips saveState to
  // dirty. Compare against the project as it was opened instead: any change to
  // a draft, or a draft that already holds photos, counts as unsaved work.
  const editedLocalDraft =
    !projectRecord && JSON.stringify(project) !== initialProjectSnapshotRef.current;
  const hasUnsavedChanges =
    saveState === 'dirty' ||
    saveState === 'error' ||
    editedLocalDraft ||
    (!projectRecord &&
      (project.assets.length > 0 || project.pages.some((page) => Object.values(page.slots).some(Boolean))));

  // Apply the account's default page tone to a brand-new, still untouched
  // draft. Existing work and manual theme choices are never overwritten.
  const preferredPageTheme = accountPreferences?.defaultPageTheme ?? null;
  const appliedDefaultThemeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!preferredPageTheme || projectRecord || project.assets.length > 0) {
      return;
    }
    const snapshot = JSON.stringify(project);
    if (snapshot !== initialProjectSnapshotRef.current && snapshot !== lastSavedSnapshotRef.current) {
      return;
    }
    const applicationKey = `${projectId ?? 'new'}:${preferredPageTheme}`;
    if (appliedDefaultThemeRef.current === applicationKey) {
      return;
    }
    appliedDefaultThemeRef.current = applicationKey;
    updateProject(
      (current) => ({
        ...current,
        pages: current.pages.map((page) => ({ ...page, theme: preferredPageTheme })),
      }),
      { recordHistory: false },
    );
  }, [lastSavedSnapshotRef, preferredPageTheme, project, projectId, projectRecord, updateProject]);

  const guardNavigation = useCallback(
    (action: () => void) => {
      if (!hasUnsavedChanges) {
        action();
        return;
      }
      void confirmAction({
        title: t('Leave this folio?'),
        body: t('This folio has unsaved changes. Leave without saving?'),
        confirmLabel: t('Leave'),
        cancelLabel: t('Stay'),
        tone: 'danger',
      }).then((confirmed) => {
        if (confirmed) {
          action();
        }
      });
    },
    [hasUnsavedChanges, t],
  );

  const handleStartNewDraft = useCallback(() => {
    const start = () => {
      appliedDefaultThemeRef.current = null;
      resetHistory();
      persistenceActionsRef.current?.startNewDraft();
    };
    if (!hasUnsavedChanges) {
      start();
      return;
    }
    void confirmAction({
      title: t('Start a new folio?'),
      body: t('Unsaved changes in this folio will be lost.'),
      confirmLabel: t('Start new'),
      cancelLabel: t('Cancel'),
    }).then((confirmed) => {
      if (confirmed) {
        start();
      }
    });
  }, [hasUnsavedChanges, resetHistory, t]);

  useEditorProjectLifecycle({
    projectId,
    project,
    projectRecord,
    loadState,
    saveConflict: Boolean(saveConflict),
    saveState,
    getInitialSlot,
    lastSavedSnapshotRef,
    saveProject,
    setProject,
    setProjectRecord,
    setSelectedPageId,
    setSelectedSlot,
    setTemplateChoice,
    setThemeChoice,
    setCustomTemplateDraft,
    setLoadState,
    setSaveState,
    setLoadError,
    setMessage,
    setCopyState,
    setShareCopyState,
  });

  const {
    handleOpenUserTemplate,
    handleSaveCurrentProjectAsTemplate,
  } = createEditorTemplateActions({
    session,
    project,
    projectRecord,
    templateSaveName,
    templateSaveDescription,
    templateSaveKind,
    templatePreserveCopy,
    selectedPageIndex,
    selectedPageId,
    navigate,
    setTemplateSaveBusy,
    setTemplateComposerOpen,
    setTemplateSaveName,
    setUserTemplates,
    setTemplateActionBusyId,
    setMessage,
  });

  const { handlePrint, handleRunExport } = createEditorExportActions({
    project,
    projectRecordId: projectRecord?.id,
    exportSettings,
    usedAssets,
    assetsById,
    printAssetsById,
    usedAssetFingerprint,
    printAssetFingerprintRef,
    getPrintStackRoot: () => printStackRef.current,
    getPrintPageRefs: () => printPageRefs.current,
    setPrintState,
    setMessage,
    setPrintAssetsById,
    setExportCaptureActive,
    setExportBusy,
    setExportCenterOpen,
    setExportPreflightIssues,
    setExportDialogMessage,
    formatBytes,
  });

  const {
    handleArchiveToggle,
    handleDuplicateCurrentProject,
    openAccountPage,
    openAdminPage,
  } = createEditorProjectShellActions({
    session,
    projectRecord,
    navigate,
    setProjectActionBusy,
    setMessage,
    setProjectRecord,
  });

  const {
    assignAsset,
    clearAssetPlacements,
    clearSelectedSlot,
    focusAssetPlacement,
    handleDeleteAsset,
    handleDeleteAssets,
    handleRetryAssetMirror,
    removeUnusedAssetsFromIssue,
  } = createEditorAssetActions({
    project,
    projectRecord,
    session,
    selectedPageId: selectedPage?.id ?? null,
    selectedSlot,
    assetUsageCounts,
    assetsById,
    libraryAssetsById,
    updateProject,
    updateSelectedPage,
    applyServerProjectRecord,
    setMessage,
    setAssetDeleteBusy,
    setAssetDeleteTargetId,
    setAssetRetryTargetId,
    setSelectedPageId,
    setSelectedSlot,
    setTemplateChoice,
    removeOwnedUpload: (assetId) => {
      deletedOwnedAssetIdsRef.current.add(assetId);
      syncOwnedUploads((current) => current.filter((upload) => upload.assetId !== assetId));
    },
  });

  const {
    addPage,
    applyTemplateChoice,
    applyTemplatePack,
    duplicatePage,
    insertPage,
    moveSelectedPage,
    removeLastPage,
    removeSelectedPage,
    reorderPages,
  } = createEditorPageActions({
    project,
    selectedPage,
    selectedPageIndex,
    templateChoice,
    customTemplateDraft,
    updateProject,
    updateSelectedPage,
    setSelectedPageId,
    setSelectedSlot,
    setTemplateChoice,
    setCustomTemplateDraft,
    setMessage,
    createPageId,
    getInitialSlot,
  });

  const openNewLayoutEditor = useCallback(() => {
    setLayoutEditor({
      mode: 'new',
      layoutId: null,
      template: createCustomTemplateDefinition({ name: t('Untitled layout') }),
      name: '',
    });
  }, [t]);

  const openEditLayoutEditor = useCallback(
    (layout: CustomLayoutRecord) => {
      const template = cloneCustomTemplateDefinition(layout.template);
      selectCustomLayout(layout);
      setLayoutEditor({
        mode: 'edit',
        layoutId: layout.id,
        template,
        name: template.name,
      });
    },
    [selectCustomLayout],
  );

  // Every selected layout can be edited. Saved custom layouts reopen in place;
  // built-in layouts and unsaved custom pages open a measured copy, so the
  // button never sits disabled on the default selection.
  const openEditSelectedLayout = useCallback(() => {
    if (activeCustomLayout) {
      openEditLayoutEditor(activeCustomLayout);
      return;
    }

    if (selectedPage.template === 'custom' && selectedPage.customTemplate) {
      setLayoutEditor({
        mode: 'new',
        layoutId: null,
        template: cloneCustomTemplateDefinition(selectedPage.customTemplate),
        name: '',
      });
      return;
    }

    const pageElement = document.querySelector<HTMLElement>('.magazine-sheet--editor .magazine-page');
    const canvas = pageElement?.querySelector<HTMLElement>(`.magazine-${selectedPage.template}`) ?? null;
    if (!canvas) {
      return;
    }
    const labels = Array.from(canvas.querySelectorAll('.asset-frame__hint')).map(
      (node) => node.textContent?.trim() ?? '',
    );
    const template = customTemplateFromPageElement({
      canvas,
      templateId: selectedPage.template,
      name: t('%s copy').replace('%s', getTemplateLabel(selectedPage.template, null)),
      labels,
    });
    if (!template) {
      return;
    }
    setLayoutEditor({ mode: 'new', layoutId: null, template, name: '' });
  }, [activeCustomLayout, openEditLayoutEditor, selectedPage, t]);

  const handleSaveLayoutEditor = useCallback(
    (template: CustomTemplateDefinition, applyToPage: boolean) => {
      const record = upsertCustomLayout(layoutEditor?.layoutId ?? null, template);
      if (applyToPage) {
        applyTemplateChoice('custom', record.template);
      }
      setLayoutEditor(null);
    },
    [applyTemplateChoice, layoutEditor?.layoutId, upsertCustomLayout],
  );

  const handleDeleteLayoutEditor = useCallback(async () => {
    if (!layoutEditor?.layoutId) {
      return;
    }

    const deleted = await deleteCustomLayoutById(layoutEditor.layoutId);
    if (deleted) {
      setLayoutEditor(null);
    }
  }, [deleteCustomLayoutById, layoutEditor?.layoutId]);

  const handleOpenProjectTemplateComposer = useCallback(() => {
    setTemplateSaveKind('project');
    setTemplateComposerOpen(true);
  }, [setTemplateComposerOpen, setTemplateSaveKind]);

  /**
   * Import one or more URLs in order. The URL string is parsed by the caller,
   * so the editor, guided studio and AI dialog all share the same ceiling and
   * the same partial-failure result.
   */
  const handleImportUrls = useCallback(
    async (urls: string[]): Promise<UrlImportResult> => {
      const requested = Array.from(new Set(urls.map((url) => url.trim()).filter(Boolean)));
      if (!requested.length || importUrlBusy) {
        return { assets: [], failedUrls: requested };
      }

      const currentProject = getProject();
      const remaining = Math.max(0, PROJECT_ASSET_LIMIT - currentProject.assets.length);
      if (remaining <= 0) {
        setMessage(
          t('This folio already holds the maximum of %s photos.').replace('%s', String(PROJECT_ASSET_LIMIT)),
        );
        return { assets: [], failedUrls: requested };
      }

      const accepted = requested.slice(0, remaining);
      const skipped = requested.slice(remaining);
      setImportUrlBusy(true);
      const assets: Asset[] = [];
      const failed: string[] = [];
      let lastError = '';

      for (const url of accepted) {
        try {
          assets.push(await importAssetFromUrl(url));
        } catch (error) {
          failed.push(url);
          lastError = error instanceof Error ? error.message : '';
        }
      }

      if (assets.length) {
        updateProject((current) => {
          const known = new Set(current.assets.map((asset) => asset.id));
          const additions = assets.filter((asset) => !known.has(asset.id));
          return { ...current, assets: [...additions, ...current.assets] };
        });
      }

      const parts: string[] = [];
      if (assets.length) {
        parts.push(
          t('Added %s from URLs.').replace(
            '%s',
            countLabel(assets.length, '1 photo', '%s photos'),
          ),
        );
      }
      if (failed.length) {
        parts.push(
          failed.length === 1 && lastError
            ? t(lastError)
            : t('%s URLs could not be imported.').replace('%s', String(failed.length)),
        );
      }
      if (skipped.length) {
        parts.push(
          t('This folio can hold %s photos; %s URLs were skipped.')
            .replace('%s', String(PROJECT_ASSET_LIMIT))
            .replace('%s', String(skipped.length)),
        );
      }
      if (!parts.length) {
        parts.push(t('No photos were imported from these URLs.'));
      }
      setMessage(parts.join(' '));
      setImportUrlBusy(false);
      return { assets, failedUrls: [...failed, ...skipped] };
    },
    [getProject, importUrlBusy, setMessage, t, updateProject],
  );

  const handleRequestUpload = useCallback((slot: string) => {
    pendingUploadSlotRef.current = slot;
    quickUploadInputRef.current?.click();
  }, []);

  const assignAssetRef = useRef(assignAsset);
  assignAssetRef.current = assignAsset;

  useEffect(() => {
    const previousCount = assetCountRef.current;
    assetCountRef.current = project.assets.length;
    const pendingSlot = pendingUploadSlotRef.current;
    if (pendingSlot && project.assets.length > previousCount && project.assets[0]) {
      assignAssetRef.current(pendingSlot, project.assets[0].id);
      pendingUploadSlotRef.current = null;
    }
  }, [project.assets]);

  const handleTextEditCommit = useCallback(
    (field: 'kicker' | 'title' | 'deck' | 'body' | 'caption', value: string) => {
      updateSelectedPage((current) => ({ ...current, [field]: value }));
    },
    [updateSelectedPage],
  );

  const handleSwapPageSlots = useCallback(
    (sourceSlot: string, targetSlot: string) => {
      if (sourceSlot === targetSlot) {
        return;
      }
      updateSelectedPage((current) => {
        const sourceAssetId = current.slots[sourceSlot];
        if (!sourceAssetId) {
          return current;
        }
        return {
          ...current,
          slots: {
            ...current.slots,
            [sourceSlot]: current.slots[targetSlot] ?? null,
            [targetSlot]: sourceAssetId,
          },
        };
      });
      setSelectedSlot(targetSlot);
    },
    [setSelectedSlot, updateSelectedPage],
  );

  useEffect(() => {
    if (!colorPickerPageId) {
      return undefined;
    }

    const closePicker = () => {
      setColorPickerPageId(null);
      setColorPickerAnchor(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePicker();
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.page-color-popover') && !target?.closest('.page-chip__color-action')) {
        closePicker();
      }
    };
    // The picker is anchored in viewport coordinates. Opening it focuses the
    // dot, and that focus can scroll the sidebar a moment later; closing on any
    // scroll made the popover vanish as soon as it appeared. Follow the anchor
    // instead, and only close once the dot itself leaves the viewport.
    const handleScroll = () => {
      const anchorElement = colorPickerButtonRef.current;
      if (!anchorElement) {
        closePicker();
        return;
      }
      const rect = anchorElement.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
        closePicker();
        return;
      }
      const next = computeColorPickerAnchor(rect);
      setColorPickerAnchor((current) =>
        current && Math.abs(current.left - next.left) < 0.5 && Math.abs(current.top - next.top) < 0.5
          ? current
          : next,
      );
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', closePicker);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', closePicker);
    };
  }, [colorPickerPageId]);

  const { handleUploadFiles } = createEditorUploadActions({
    navigate,
    session,
    setProject,
    setMessage,
    setUploadState,
    updateProject,
  });
  const handleUploadFilesWithLimit = useCallback(
    async (files: File[]) => {
      const remaining = PROJECT_ASSET_LIMIT - project.assets.length;
      if (files.length > remaining) {
        setMessage(
          remaining > 0
            ? t('This folio can hold %s photos. Add %s more or remove unused photos first.')
                .replace('%s', String(PROJECT_ASSET_LIMIT))
                .replace('%s', String(remaining))
            : t('This folio already holds the maximum of %s photos.').replace('%s', String(PROJECT_ASSET_LIMIT)),
        );
        return null;
      }

      return handleUploadFiles(files, {
        onFailures: (failed) => setFailedUploads(failed),
      });
    },
    [handleUploadFiles, project.assets.length, setMessage, t],
  );

  const retryFailedUploads = useCallback(async () => {
    const files = failedUploads;
    if (!files.length) {
      return null;
    }
    setFailedUploads([]);
    return handleUploadFilesWithLimit(files);
  }, [failedUploads, handleUploadFilesWithLimit]);

  // The guided studio and AI dialog upload through this guard: they show the
  // thrown message inside their own surfaces instead of letting a save fail
  // later with the server's "too many assets" error.
  const handleUploadFilesForStudio = useCallback(
    async (files: File[]) => {
      const remaining = Math.max(0, PROJECT_ASSET_LIMIT - project.assets.length);
      if (files.length > remaining) {
        throw new Error(
          remaining > 0
            ? t('This folio can hold %s photos. %s slots are free; remove unused photos to add more.')
                .replace('%s', String(PROJECT_ASSET_LIMIT))
                .replace('%s', String(remaining))
            : t('This folio already holds the maximum of %s photos.').replace('%s', String(PROJECT_ASSET_LIMIT)),
        );
      }
      return handleUploadFiles(files, { onFailures: setFailedUploads });
    },
    [handleUploadFiles, project.assets.length, t],
  );

  const aiPhotoCapacity = Math.max(0, PROJECT_ASSET_LIMIT - project.assets.length);

  const openAiDialog = useCallback(() => {
    if (!session) {
      navigate(`/auth?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
      return;
    }

    if (aiPhotoCapacity <= 0) {
      setMessage(
        t('This folio is full. Remove unused photos before using AI arrangement.').replace(
          '%s',
          String(PROJECT_ASSET_LIMIT),
        ),
      );
      return;
    }

    setAiDialogMounted(true);
    setAiDialogOpen(true);
  }, [aiPhotoCapacity, navigate, session, setMessage, t]);

  /**
   * UnAlbum photos shown in the grids are still remote. The first use copies
   * the file server-side (with its upstream AI tags) and returns the local
   * asset, so selecting one is a single click for the user. Concurrent clicks
   * share one request.
   */
  const importUnalbumPhoto = useCallback(
    async (photo: UnalbumPhoto): Promise<Asset | null> => {
      const inflight = unalbumImportPromisesRef.current.get(photo.id);
      if (inflight) {
        return inflight;
      }
      if (project.assets.length >= PROJECT_ASSET_LIMIT) {
        setMessage(t('This folio already holds the maximum of %s photos.').replace('%s', String(PROJECT_ASSET_LIMIT)));
        return null;
      }

      const task = importUnalbumPhotos([photo.id])
        .then(({ assets }) => {
          const asset = assets[0] ?? null;
          if (!asset) {
            return null;
          }
          updateProject((current) => ({
            ...current,
            assets: [asset, ...current.assets.filter((entry) => entry.id !== asset.id)],
          }));
          setMessage(t('Added 1 photo from UnAlbum.'));
          return asset;
        })
        .catch((error) => {
          const timedOut =
            error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
          setMessage(
            timedOut
              ? t('UnAlbum did not answer in time. Please try again.')
              : error instanceof Error
                ? t(error.message)
                : t('Unable to import this photo from UnAlbum.'),
          );
          return null;
        })
        .finally(() => {
          unalbumImportPromisesRef.current.delete(photo.id);
        });

      unalbumImportPromisesRef.current.set(photo.id, task);
      return task;
    },
    [project.assets.length, setMessage, t, updateProject],
  );

  /**
   * Places an UnAlbum photo into the selected frame immediately using its
   * cached preview, while the real copy is written in the background. The folio
   * itself only changes when the copy exists, so a pending preview can never be
   * saved, shared, or exported.
   */
  const useUnalbumPhotoInFolio = useCallback(
    async (photo: UnalbumPhoto): Promise<Asset | null> => {
      const pageId = selectedPage?.id ?? null;
      const slot = selectedSlot;
      if (!pageId || !slot) {
        return importUnalbumPhoto(photo);
      }

      const slotKey = `${pageId}:${slot}`;
      pendingUnalbumSlotsRef.current.set(slotKey, photo.id);
      const remoteAsset = unalbumPhotoToAsset(photo);
      const previewSrc = remoteAsset.variants?.thumb?.src || remoteAsset.src;
      const previewAsset = {
        ...remoteAsset,
        id: `unalbum-pending:${photo.id}`,
        pending: true,
        src: previewSrc,
        variants: {
          original: { src: previewSrc },
          preview: { src: previewSrc },
          thumb: { src: previewSrc },
        },
      };
      setPendingUnalbumPlacements((current) => [
        ...current.filter((entry) => `${entry.pageId}:${entry.slot}` !== slotKey),
        { photoId: photo.id, pageId, slot, asset: previewAsset },
      ]);

      const asset = await importUnalbumPhoto(photo);
      // A newer click on the same frame wins; do not overwrite it with a slower
      // earlier import.
      if (pendingUnalbumSlotsRef.current.get(slotKey) !== photo.id) {
        return asset;
      }
      pendingUnalbumSlotsRef.current.delete(slotKey);
      setPendingUnalbumPlacements((current) => current.filter((entry) => `${entry.pageId}:${entry.slot}` !== slotKey));

      if (asset) {
        updateProject(
          (current) =>
            assignAssetToProject({
              project: current,
              selectedPageId: pageId,
              assetsById,
              libraryAssetsById,
              slot,
              assetId: asset.id,
              sourceAsset: asset,
            }) ?? current,
        );
      }
      return asset;
    },
    [
      assetsById,
      importUnalbumPhoto,
      libraryAssetsById,
      selectedPage?.id,
      selectedSlot,
      updateProject,
    ],
  );

  const pendingPlacementsForPage = useMemo(
    () =>
      selectedPage
        ? pendingUnalbumPlacements.filter((placement) => placement.pageId === selectedPage.id)
        : [],
    [pendingUnalbumPlacements, selectedPage],
  );
  const previewAssetsById = useMemo(() => {
    if (!pendingPlacementsForPage.length) {
      return assetsById;
    }
    const merged = { ...assetsById };
    pendingPlacementsForPage.forEach((placement) => {
      merged[placement.asset.id] = placement.asset;
    });
    return merged;
  }, [assetsById, pendingPlacementsForPage]);
  const previewSelectedPage = useMemo(() => {
    if (!selectedPage || !pendingPlacementsForPage.length) {
      return selectedPage;
    }
    const slots = { ...selectedPage.slots };
    pendingPlacementsForPage.forEach((placement) => {
      slots[placement.slot] = placement.asset.id;
    });
    return { ...selectedPage, slots };
  }, [pendingPlacementsForPage, selectedPage]);

  const remoteUnalbumPhotos = useMemo(() => {
    const imported = new Set(
      libraryAssets.map((asset) => asset.unalbumId).filter((id): id is string => Boolean(id)),
    );
    return unalbumPhotos.photos
      .filter((photo) => !imported.has(photo.id))
      .map((photo) => ({ photo, asset: unalbumPhotoToAsset(photo) }));
  }, [libraryAssets, unalbumPhotos.photos]);

  const openGuidedStudio = useCallback(async () => {
    if (!session) {
      const signIn = await confirmAction({
        title: t('Sign in to save your progress?'),
        body: t('Sign in to keep this folio, share a link, and use AI tools. You can also continue as a guest; AI features stay locked.'),
        confirmLabel: t('Sign in'),
        cancelLabel: t('Continue as guest'),
      });
      if (signIn) {
        navigate(`/auth?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
        return;
      }
    }
    setGuidedMounted(true);
    setGuidedOpen(true);
  }, [navigate, session, t]);

  // A brand-new `/editor` draft opens on the photo wall. An existing local
  // draft, a saved project, or a browser that chose the classic editor goes
  // straight to the page editor.
  const guidedIntroShownRef = useRef(startsInGuidedStudio);
  useEffect(() => {
    if (guidedIntroShownRef.current || projectId) {
      return;
    }
    if (!freshDraft || readEditorEntryPreference() === 'classic') {
      return;
    }
    guidedIntroShownRef.current = true;
    setGuidedMounted(true);
    setGuidedOpen(true);
  }, [freshDraft, projectId]);

  // beforeunload covers reloads and tab closes; this covers in-app links
  // (Home, Account, My Account) so leaving the editor is not a silent data loss.
  useEffect(() => {
    if (!hasUnsavedChanges) {
      return undefined;
    }
    const handleAnchorClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) {
        return;
      }
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) {
        return;
      }
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) {
        return;
      }
      event.preventDefault();
      void confirmAction({
        title: t('Leave this folio?'),
        body: t('This folio has unsaved changes. Leave without saving?'),
        confirmLabel: t('Leave'),
        cancelLabel: t('Stay'),
        tone: 'danger',
      }).then((confirmed) => {
        if (confirmed) {
          window.location.assign(url.href);
        }
      });
    };
    document.addEventListener('click', handleAnchorClick, true);
    return () => document.removeEventListener('click', handleAnchorClick, true);
  }, [hasUnsavedChanges, t]);

  // A draft or an unsaved edit is real work; closing the tab without saving
  // must ask first instead of silently dropping it.
  useEffect(() => {
    const unsaved = saveState === 'dirty' || saveState === 'error' || (!projectRecord && project.assets.length > 0);
    if (!unsaved) {
      return undefined;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [project.assets.length, projectRecord, saveState]);

  const handleGuidedApply = useCallback(
    (pages: PageData[], usedAssets: Asset[]) => {
      if (!pages.length) {
        return;
      }
      // Photos created or picked inside the studio may not be in this folio yet;
      // the pages reference them, so they must join the project assets.
      updateProject((current) => {
        const byId = new Map(current.assets.map((asset) => [asset.id, asset]));
        usedAssets.forEach((asset) => {
          if (!byId.has(asset.id)) {
            byId.set(asset.id, asset);
          }
        });
        return { ...current, pages, assets: Array.from(byId.values()) };
      });
      selectPage(pages[0].id);
      setGuidedOpen(false);
      setMessage(t('Your folio is ready. Fine-tune the copy and publish when you are happy.'));
    },
    [selectPage, setMessage, t, updateProject],
  );

  const handleApplyAiPlan = useCallback(
    async (bundle: AiPlanBundle, plan: AiPlan, photos: AiPhoto[]) => {
      const localPhotos = photos.filter((photo) => photo.kind === 'local' && photo.file);
      let uploaded: Array<Asset | null> | undefined = [];
      if (localPhotos.length) {
        uploaded = await handleUploadFilesForStudio(localPhotos.map((photo) => photo.file!));
        if (!uploaded) {
          throw new Error(t('Unable to upload the selected photos.'));
        }
      }

      let localIndex = 0;
      const resolvedAssets: Array<Asset | null> = photos.map((photo) => {
        if (photo.kind === 'asset') {
          return photo.asset ?? assetsById[photo.assetId ?? ''] ?? null;
        }
        const asset = uploaded?.[localIndex] ?? null;
        localIndex += 1;
        return asset;
      });
      const availableAssets = resolvedAssets.filter((asset): asset is Asset => Boolean(asset));
      if (!availableAssets.length) {
        throw new Error(t('None of the selected photos could be uploaded.'));
      }

      const latestProject = getProject();
      const usedIndexes = new Set(plan.pages.flatMap((page) => page.assetIndexes));
      const usedAssets = resolvedAssets.filter(
        (asset, index): asset is Asset => Boolean(asset) && usedIndexes.has(index),
      );
      const resolvedIds = new Set(usedAssets.map((asset) => asset.id));
      const projectWithUploads = {
        ...latestProject,
        assets: [...usedAssets, ...latestProject.assets.filter((asset) => !resolvedIds.has(asset.id))],
      };
      const nextProject = applyAiPlanToProject({
        project: projectWithUploads,
        bundle,
        plan,
        assets: resolvedAssets,
        createPageId,
      });
      updateProject(() => nextProject);

      const firstPage = nextProject.pages[0];
      if (firstPage) {
        setSelectedPageId(firstPage.id);
        setSelectedSlot(getInitialSlot(firstPage));
        setTemplateChoice(firstPage.template);
      }

      const failedCount = resolvedAssets.filter((asset) => !asset).length;
      setMessage(
        failedCount > 0
          ? t('AI arrangement applied. %s photos could not be uploaded and their frames are empty.').replace(
              '%s',
              String(failedCount),
            )
          : t('AI arrangement applied.'),
      );
    },
    [
      assetsById,
      getProject,
      handleUploadFilesForStudio,
      setMessage,
      setSelectedPageId,
      setSelectedSlot,
      setTemplateChoice,
      t,
      updateProject,
    ],
  );


  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }

      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (key !== 'z') {
        return;
      }

      event.preventDefault();
      if (event.shiftKey) {
        redo();
      } else {
        undo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [redo, undo]);

  if (!selectedPage) {
    return (
      <EditorUnavailableState
        loadError="This folio has no pages to edit. Start a new draft to keep working."
        startNewDraft={handleStartNewDraft}
      />
    );
  }

  const slotLabelKeys: Record<string, string> = {
    hero: 'Hero',
    lead: 'Lead frame',
    left: 'Left frame',
    right: 'Right frame',
    top: 'Top frame',
    bottom: 'Bottom frame',
    a: 'Frame A',
    b: 'Frame B',
    c: 'Frame C',
    d: 'Frame D',
  };
  const selectedFrameLabel =
    selectedSlot && selectedPage?.template === 'custom'
      ? selectedPage.customTemplate?.frames.find((frame) => frame.slot === selectedSlot)?.label ?? selectedSlot
      : selectedSlot
        ? t(slotLabelKeys[selectedSlot] ?? selectedSlot)
        : null;
  const fallbackStatus = !projectRecord
    ? hasGuestUploadAssets
      ? session
        ? guestUploadTransferBusy
          ? t('Attaching recovered local uploads to this account before saving.')
          : t('Recovered local uploads are still pending account attachment before this folio can be saved.')
        : t('Local uploads are kept on this device. Sign in to attach them to your account before creating a saved link.')
      : t('Draft only. Save this folio to keep it on the server and create a shareable link.')
    : legacyProjectReadOnly
      ? session
        ? t('Legacy read-only project. Duplicate it into your account before saving, sharing, or archiving.')
        : t('Legacy read-only project. Sign in to duplicate it into your account before editing.')
      : !isOnline
        ? t('You are offline. Edits stay in this browser and will save when the connection returns.')
        : saveState === 'saving'
          ? t('Saving changes to the server...')
          : saveState === 'dirty'
            ? t('Changes queued. Autosave will sync this folio shortly.')
            : saveState === 'error'
              ? t('Save failed. Retry to keep this URL current.')
              : formatSavedAt(projectRecord.updatedAt);
  // Pending/unsaved state must never be hidden behind an action message such as
  // "Preset applied"; the user needs to see that the folio still has to be saved.
  const showSaveState =
    saveState === 'dirty' || saveState === 'saving' || saveState === 'error' || !projectRecord || legacyProjectReadOnly;
  // The lifecycle re-sends the draft hint as an action message; it is already
  // the fallback, so showing both would print the same sentence twice.
  const actionMessage = message && message !== DRAFT_ONLY_MESSAGE ? t(message) : null;
  const statusText =
    printBusy
      ? t('Preparing print-ready pages %s/%s...')
          .replace('%s', String(printState.completedAssets))
          .replace('%s', String(printState.totalAssets))
      : assetMutationBusy
        ? t('Updating the media library...')
      : uploadState.phase === 'preparing'
        ? t('Preparing upload %s/%s...')
          .replace('%s', String(uploadState.completedFiles))
          .replace('%s', String(uploadState.totalFiles))
        : uploadState.phase === 'uploading'
          ? `${session ? t('Uploading') : t('Adding')} images %s%...`.replace('%s', String(uploadProgressPercent))
          : showSaveState
            ? // Keep the unsaved/read-only hint, but never swallow the action
              // result: a failed URL import in a new draft used to disappear
              // behind "Draft only" with no visible error at all.
              actionMessage && actionMessage !== fallbackStatus
              ? `${actionMessage} · ${fallbackStatus}`
              : fallbackStatus
            : actionMessage ?? fallbackStatus;
  const sequenceLabel =
    project.pages.length === 1 ? t('1 page') : t('%s pages').replace('%s', String(project.pages.length));
  const selectedPagePositionLabel = t('Page %s of %s')
    .replace('%s', String(selectedPageIndex + 1))
    .replace('%s', String(project.pages.length));
  const selectedTemplateLabel = getTemplateLabel(templateChoice, templateChoice === 'custom' ? customTemplateDraft : null);
  const isCurrentLayoutSelected =
    templateChoice === 'custom'
      ? Boolean(
          selectedPage.template === 'custom' &&
            selectedPage.customTemplate &&
            customTemplatesEqual(customTemplateDraft, selectedPage.customTemplate),
        )
      : templateChoice === selectedPage.template;
  const selectedAssetId = selectedSlot ? selectedPage.slots[selectedSlot] : null;
  const selectedPageUsesKicker = templateUsesKicker(selectedPage.template);
  const selectedPageUsesDeck = templateUsesDeck(selectedPage.template);
  const selectedPageUsesBody = templateUsesBody(selectedPage.template, selectedPage.customTemplate);
  const projectModeTag = !projectRecord
    ? session
      ? t('Local draft')
      : t('Guest draft')
    : legacyProjectReadOnly
      ? t('Legacy read-only')
      : projectRecord.archivedAt
        ? t('Archived')
        : t('Saved link');
  const publicShareUrl =
    projectRecord?.share.path && typeof window !== 'undefined' ? new URL(projectRecord.share.path, window.location.origin).toString() : '';
  const publicShareCopyLabel =
    shareCopyState === 'copied' ? t('Copied') : shareCopyState === 'error' ? t('Copy failed') : t('Copy public link');
  const saveActionLabel = saveState === 'saving'
    ? t('Saving…')
    : legacyProjectReadOnly
      ? t('Duplicate to edit')
      : hasGuestUploadAssets
        ? session
          ? t('Uploads pending')
          : t('Sign in to save')
        : projectRecord
          ? t('Save')
          : t('Save folio');
  const exportActionBusy = exportBusy || printBusy;
  const exportActionLabel = exportActionBusy ? t('Preparing…') : exportCenterOpen ? t('Close export') : t('Export');
  const themeChoiceMatchesAllPages = project.pages.every((page) => page.theme === themeChoice);
  const exportSubmitDefaultLabel =
    exportSettings.format === 'project'
      ? t('Download project')
      : exportSettings.format === 'pdf'
        ? t('Export PDF')
        : exportSettings.jpgMode === 'combined'
          ? t('Export stitched JPG')
          : t('Export JPG set');
  const exportSubmitLabel =
    exportDialogState?.text ??
    (printBusy ? `Preparing ${printState.completedAssets}/${printState.totalAssets}...` : exportSubmitDefaultLabel);
  const templateSaveActionLabel =
    templateSaveBusy ? t('Saving…') : templateSaveKind === 'page' ? t('Save page template') : t('Save project template');
  const archiveActionLabel =
    projectActionBusy === 'archive'
      ? t('Archiving…')
      : projectActionBusy === 'unarchive'
        ? t('Restoring…')
        : projectRecord?.archivedAt
          ? t('Unarchive')
          : t('Archive');
  const hoveredTemplateMeta = templateHoverPreview ? templateMeta[templateHoverPreview.templateId] : null;
  const hoveredTemplateLabel = templateHoverPreview
    ? templateHoverPreview.label ??
      getTemplateLabel(templateHoverPreview.templateId, templateHoverPreview.templateId === 'custom' ? customTemplateDraft : null)
    : '';
  const hoveredTemplateDescription = templateHoverPreview
    ? templateHoverPreview.description ??
      (templateHoverPreview.templateId === 'custom'
        ? t('Current custom scaffold preview.')
        : hoveredTemplateMeta?.description ?? '')
    : '';
  const hoveredTemplateUseCase = templateHoverPreview?.useCase ?? hoveredTemplateMeta?.useCase ?? '';
  const protectedProjectLocked = authReady && !authRefreshFailed && !session && Boolean(projectRecord?.ownerUserId);
  const projectTemplateSectionTag = t('%s ready').replace('%s', String(visibleTemplatePackIds.length));
  const showLoadingShell = useDelayedVisibility(loadState === 'loading');

  if (loadState === 'loading') {
    if (!showLoadingShell) {
      return <div className="editor-shell" aria-hidden="true" />;
    }

    return <EditorLoadingState />;
  }

  if (loadState === 'error') {
    return <EditorUnavailableState loadError={loadError} startNewDraft={handleStartNewDraft} />;
  }

  if (protectedProjectLocked) {
    return <EditorLockedState openAccountPage={openAccountPage} startNewDraft={handleStartNewDraft} />;
  }

  const renderLayoutCard = (entry: (typeof layoutPickerEntries)[number]) => {
    if (entry.kind === 'custom') {
      const layout = entry.layout;
      const isSelected = templateChoice === 'custom' && activeCustomLayoutId === layout.id;
      const description = layout.summary
        ? t(layout.summary)
        : countLabel(layout.template.frames.length, '1 frame', '%s frames');
      const openPreview = (element: HTMLElement, point?: { x: number; y: number }) =>
        openTemplateHoverPreview('custom', element, point, {
          label: layout.name,
          description,
        });

      return (
        <article
          key={entry.key}
          className={`layout-card layout-card--custom ${isSelected ? 'is-active' : ''}`}
          onMouseEnter={(event) => openPreview(event.currentTarget, { x: event.clientX, y: event.clientY })}
          onMouseMove={(event) => openPreview(event.currentTarget, { x: event.clientX, y: event.clientY })}
          onMouseLeave={clearTemplateHoverPreview}
        >
          <button
            type="button"
            className="layout-card__pick"
            aria-pressed={isSelected}
            onClick={() => void selectCustomLayout(layout)}
            onFocus={(event) => openPreview(event.currentTarget)}
            onBlur={clearTemplateHoverPreview}
          >
            <LayoutThumbnail templateId="custom" customTemplate={layout.template} />
            <span className="layout-card__name">{t(layout.name)}</span>
          </button>
        </article>
      );
    }

    const templateId = entry.templateId;
    const isSelected = templateChoice === templateId;
    const openPreview = (element: HTMLElement, point?: { x: number; y: number }) =>
      openTemplateHoverPreview(templateId, element, point);

    return (
      <article
        key={entry.key}
        className={`layout-card ${isSelected ? 'is-active' : ''}`}
        onMouseEnter={(event) => openPreview(event.currentTarget, { x: event.clientX, y: event.clientY })}
        onMouseMove={(event) => openPreview(event.currentTarget, { x: event.clientX, y: event.clientY })}
        onMouseLeave={clearTemplateHoverPreview}
      >
        <button
          type="button"
          className="layout-card__pick"
          aria-pressed={isSelected}
          onClick={() => void selectBuiltinLayout(templateId)}
          onFocus={(event) => openPreview(event.currentTarget)}
          onBlur={clearTemplateHoverPreview}
        >
          <LayoutThumbnail templateId={templateId} />
          <span className="layout-card__name">{t(templateMeta[templateId].label)}</span>
        </button>
      </article>
    );
  };

  const projectHasContent =
    project.assets.length > 0 ||
    project.pages.some((page) => Object.values(page.slots).some(Boolean));

  const shareSnapshotDirty =
    Boolean(projectRecord) && JSON.stringify(project) !== lastSavedSnapshotRef.current;

  async function performShare() {
    setShareError(null);
    setShareBusy(true);
    try {
      const result = await saveProject({ manual: true, share: true });
      if (!result.saved) {
        setShareError(result.error);
        shareRetryRef.current = performShare;
        return;
      }
      if (result.shareError) {
        setShareError(result.shareError);
        shareRetryRef.current = performShare;
      }
    } catch (error) {
      setShareError(error instanceof Error ? error.message : t('Unable to share this folio.'));
      shareRetryRef.current = performShare;
    } finally {
      setShareBusy(false);
    }
  }

  async function performRotateShare() {
    setShareError(null);
    setShareBusy(true);
    try {
      const result = await saveProject({ manual: true, share: true, rotateShare: true });
      if (!result.saved) {
        setShareError(result.error);
        shareRetryRef.current = performRotateShare;
        return;
      }
      if (result.shareError) {
        setShareError(result.shareError);
        shareRetryRef.current = performRotateShare;
      }
    } catch (error) {
      setShareError(error instanceof Error ? error.message : t('Unable to regenerate the share link.'));
      shareRetryRef.current = performRotateShare;
    } finally {
      setShareBusy(false);
    }
  }

  async function handleShareRetry() {
    setShareError(null);
    const retry = shareRetryRef.current ?? performShare;
    shareRetryRef.current = null;
    await retry();
  }

  const ensureSharedContentSaved = async (): Promise<boolean> => {
    if (!projectRecord || !shareSnapshotDirty) {
      return true;
    }
    const result = await saveProject({ manual: true });
    if (!result.saved) {
      setShareError(result.error);
      shareRetryRef.current = performShare;
      return false;
    }
    if ('shareError' in result && result.shareError) {
      setShareError(result.shareError);
      shareRetryRef.current = performShare;
      return false;
    }
    return true;
  };

  /**
   * A public link needs a saved folio. Ask for the save and do both in one
   * action; for an already-saved private folio, save pending edits first and
   * then publish, so the live link always matches what the editor shows.
   */
  async function handleShareRequest() {
    setShareError(null);
    if (!session) {
      const signIn = await confirmAction({
        title: t('Sign in to share this folio?'),
        body: t('Saving and sharing need an account. Sign in, then finish this folio without losing it.'),
        confirmLabel: t('Sign in'),
      });
      if (signIn) {
        navigate(`/auth?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
      }
      return;
    }
    if (!projectRecord) {
      const saveFirst = await confirmAction({
        title: t('Save this folio before sharing?'),
        body: t('A public link needs a saved folio. Save it now, then share it.'),
        confirmLabel: t('Save and share'),
        cancelLabel: t('Not now'),
      });
      if (!saveFirst) {
        return;
      }
    }
    shareRetryRef.current = performShare;
    await performShare();
  }

  async function handleRegenerateShare() {
    const confirmed = await confirmAction({
      title: t('Regenerate the public share link?'),
      body: t('The current link will stop working immediately. Anyone using it will need the new link.'),
      confirmLabel: t('Regenerate link'),
      cancelLabel: t('Cancel'),
    });
    if (!confirmed) {
      return;
    }
    shareRetryRef.current = performRotateShare;
    await performRotateShare();
  }

  async function handleCopyWithLatestSave() {
    setShareError(null);
    setShareBusy(true);
    try {
      if (!(await ensureSharedContentSaved())) {
        return;
      }
      await handleCopyPublicShareLink();
    } finally {
      setShareBusy(false);
    }
  }

  async function handleOpenSharedWithLatestSave() {
    setShareError(null);
    setShareBusy(true);
    try {
      if (!(await ensureSharedContentSaved())) {
        return;
      }
      if (projectRecord?.share.path) {
        window.open(projectRecord.share.path, '_blank', 'noopener,noreferrer');
      }
    } finally {
      setShareBusy(false);
    }
  }

  async function handleDisableShareWithReset() {
    setShareError(null);
    shareRetryRef.current = null;
    await handleDisableProjectShare();
  }

  /**
   * Saving a guest draft needs an account: prompt sign-in instead of printing
   * a status-line message that is easy to miss.
   */
  function handleSaveRequest() {
    if (!session) {
      void confirmAction({
        title: t('Sign in to save this folio?'),
        body: t('Saved folios, uploads and share links live in your account. Sign in to keep this draft.'),
        confirmLabel: t('Sign in'),
        cancelLabel: t('Not now'),
      }).then((signIn) => {
        if (signIn) {
          navigate(`/auth?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
        }
      });
      return;
    }
    void saveProject({ manual: true });
  }

  const sharePanelBody = (
    <>
      <div className="editor-project-share__head">
        <span className="editor-project-share__label">{t('Share project')}</span>
        <span className="panel-tag">
          {!projectRecord ? t('Save first') : projectRecord.share.enabled ? t('Live') : t('Off')}
        </span>
      </div>
      {shareError ? (
        <div className="editor-share-error" role="alert">
          <span>{shareError}</span>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={shareBusy || legacyProjectReadOnly}
            onClick={() => void handleShareRetry()}
          >
            {t('Try again')}
          </button>
        </div>
      ) : null}
            {!projectRecord || !projectRecord.share.enabled ? (
              <p className="panel-note">
                {!projectRecord
                  ? t('Save to create a link.')
                  : legacyProjectReadOnly
                    ? t('Duplicate to enable sharing.')
                    : t('Enable sharing to publish a read-only viewer.')}
              </p>
            ) : null}
            {projectRecord?.share.enabled ? (
              <label className="field">
                <span>{t('Share link')}</span>
                <input readOnly value={publicShareUrl} />
              </label>
            ) : null}
            {projectRecord?.share.enabled ? (
              <p className="panel-note editor-share-views">
                {projectRecord.share.views > 0
                  ? countLabel(projectRecord.share.views, 'Viewed 1 time', 'Viewed %s times')
                  : t('No views yet')}
              </p>
            ) : null}
            {projectRecord?.share.enabled ? (
              <div className="share-actions">
                <button
                  type="button"
                  className="button button--primary button--small"
                  disabled={shareBusy}
                  onClick={() => void handleCopyWithLatestSave()}
                >
                  {publicShareCopyLabel}
                </button>
                <MenuButton label={t('More share actions')} trigger="…">
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-button__item"
                    disabled={shareBusy}
                    onClick={() => void handleOpenSharedWithLatestSave()}
                  >
                    {t('Open shared')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-button__item"
                    disabled={shareBusy || legacyProjectReadOnly}
                    onClick={() => void handleRegenerateShare()}
                  >
                    {shareBusy ? t('Updating…') : t('Regenerate')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-button__item"
                    disabled={shareBusy || legacyProjectReadOnly}
                    onClick={() => void handleDisableShareWithReset()}
                  >
                    {shareBusy ? t('Updating…') : t('Disable')}
                  </button>
                </MenuButton>
              </div>
            ) : (
              <button
                type="button"
                className="button button--primary button--small"
                disabled={shareBusy || legacyProjectReadOnly}
                title={legacyProjectReadOnly ? t('Duplicate this folio to share it.') : undefined}
                onClick={() => void handleShareRequest()}
              >
                {shareBusy ? t('Sharing…') : t('Share project')}
              </button>
            )}
    </>
  );

  const layoutPickerActions = (
                <div className="layout-selection-actions">
                  <div className="layout-selection-actions__buttons editor-button-grid editor-button-grid--two">
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={project.pages.length >= PROJECT_PAGE_LIMIT}
                      onClick={() => {
                        insertPage(templateChoice, 'before');
                        setLayoutDialogOpen(false);
                      }}
                    >
                      {t('Insert above')}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={project.pages.length >= PROJECT_PAGE_LIMIT}
                      onClick={() => {
                        insertPage(templateChoice, 'after');
                        setLayoutDialogOpen(false);
                      }}
                    >
                      {t('Insert below')}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--small layout-selection-actions__edit"
                      onClick={() => {
                        setLayoutDialogOpen(false);
                        openEditSelectedLayout();
                      }}
                    >
                      {t('Edit layout')}
                    </button>
                    <button
                      type="button"
                      className="button button--primary button--small layout-selection-actions__replace"
                      disabled={isCurrentLayoutSelected}
                      onClick={() => {
                        applyTemplateChoice(templateChoice);
                        setLayoutDialogOpen(false);
                      }}
                    >
                      {t('Replace this page')}
                    </button>
                  </div>
                </div>
  );

  /** The picker opens on the selected page's own capacity, not on "all". */
  const openLayoutDialog = () => {
    const capacity =
      selectedPage.template === 'custom' && selectedPage.customTemplate
        ? selectedPage.customTemplate.frames.length
        : templateMeta[selectedPage.template]?.slots.length ?? 0;
    setLayoutSlotFilter(capacity);
    setLayoutDialogOpen(true);
  };

  const layoutPickerBody = (
    <>
                <div className="layout-filter" role="group" aria-label={t('Filter layouts by photo count')}>
                  {[0, 1, 2, 3, 4, 5, 6].map((count) => (
                    <button
                      key={count}
                      type="button"
                      className={`ai-style-pill${layoutSlotFilter === count ? ' is-active' : ''}`}
                      aria-pressed={layoutSlotFilter === count}
                      onClick={() => setLayoutSlotFilter(count)}
                    >
                      {count === 0
                        ? t('All layouts')
                        : count === 1
                          ? t('1 photo')
                          : t('%s photos').replace('%s', String(count))}
                    </button>
                  ))}
                </div>
                <div className="layout-grid">
                  {layoutPickerEntries.map(renderLayoutCard)}
                </div>
                {!layoutPickerEntries.length ? (
                  <p className="panel-note">
                    {t('No saved layout holds %s photos.').replace('%s', String(layoutSlotFilter))}
                  </p>
                ) : null}

    </>
  );

  const projectPacksBody = (
    <>
              <div className="template-pack-grid">
                {visibleTemplatePackIds.map((packId) => {
                  const pack = templatePacks[packId];
                  return (
                    <article key={packId} className={`template-pack-card ${packId === defaultTemplatePackId ? 'is-featured' : ''}`}>
                      <div className="template-pack-card__copy">
                        <span>{packId === defaultTemplatePackId ? t('%s default').replace('%s', t(pack.label)) : t(pack.label)}</span>
                        <strong>{t(pack.summary)}</strong>
                        <p>{t(pack.description)}</p>
                      </div>
                      <p className="template-pack-card__stats">
                        {t('%s pages · %s image areas')
                          .replace('%s', String(pack.pages.length))
                          .replace('%s', String(countImageSlots(pack.pages)))}
                      </p>
                      <p className="template-pack-card__sequence">
                        {pack.pages
                          .map((page) => t(getTemplateLabel(page.template, page.customTemplate)))
                          .join(' / ')}
                      </p>
                      <div className="template-pack-card__actions">
                        <button
                          type="button"
                          className="button button--ghost button--small"
                          title={t('Replaces every page in this folio. Photos stay in the media library.')}
                          onClick={() => {
                            setTemplatePacksOpen(false);
                            applyTemplatePack(packId, 'replace');
                          }}
                        >
                          {t('Use as project')}</button>
                        <button
                          type="button"
                          className="button button--ghost button--small"
                          onClick={() => {
                            setTemplatePacksOpen(false);
                            applyTemplatePack(packId, 'insert');
                          }}
                        >
                          {t('Insert')}</button>
                      </div>
                    </article>
                  );
                })}
              </div>
            <button
              type="button"
              className="button button--ghost button--small template-pack-save"
              disabled={!session}
              title={!session ? t('Sign in to save project templates.') : t('Save the current folio as a reusable project template.')}
              onClick={() => {
                setTemplatePacksOpen(false);
                handleOpenProjectTemplateComposer();
              }}
            >
              {t('Save current project as template')}
            </button>
    </>
  );

  return (
    <div className={`editor-shell${authReady && !session ? ' editor-shell--guest' : ''}`}>
      <h1 className="sr-only">{t('Folio editor')}</h1>
      {authReady && !session ? (
        <div className="editor-guest-banner" role="status">
          <span>
            {t('You are not signed in. Sign in to save your progress, share your folio, and use AI tools.')}
          </span>
          <Link
            className="button button--primary button--small"
            to={`/auth?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`}
          >
            {t('Sign in')}
          </Link>
        </div>
      ) : null}
      <input
        ref={quickUploadInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        hidden
        aria-label={t('Upload photo')}
        onChange={(event) => {
          const input = event.currentTarget;
          const files = Array.from(input.files ?? []);
          if (files.length) {
            void handleUploadFilesWithLimit(files);
          }
          input.value = '';
        }}
      />
      <div className="editor-layout">
        <aside className="editor-sidebar editor-sidebar--navigation">
          <section className="page-strip-panel">
            <div className="editor-panel__toolbar">
              <span className="editor-panel__label">{t('Sequence')}</span>
              <span className="panel-tag">{sequenceLabel}</span>
              <PanelCollapseToggle />
            </div>
            <ul className="page-strip-titles" aria-label={t('Page titles')}>
              {project.pages.map((page, index) => (
                <Fragment key={page.id}>
                  {page.section && page.section !== project.pages[index - 1]?.section ? (
                    <li className="page-strip-titles__group">{page.section}</li>
                  ) : null}
                  <li>
                    <button
                      type="button"
                      className={page.id === selectedPage.id ? 'is-active' : ''}
                      title={page.title || t('Untitled page')}
                      onClick={() => {
                        selectPage(page.id);
                        setColorPickerPageId(null);
                      }}
                    >
                      <span className="page-strip-titles__index">{String(index + 1).padStart(2, '0')}</span>
                      <span className="page-strip-titles__text">{page.title || t('Untitled page')}</span>
                    </button>
                  </li>
                </Fragment>
              ))}
            </ul>
            {project.pages.length % 2 === 1 ? (
              <div className="editor-page-parity" role="status">
                <div className="editor-page-parity__copy">
                  <strong>{t('Odd page count')}</strong>
                  <span>
                    {t('Spreads pair two pages. Add or remove one page so the folio reads as complete spreads.')}
                  </span>
                </div>
                <div className="editor-page-parity__actions">
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    disabled={project.pages.length >= PROJECT_PAGE_LIMIT}
                    onClick={() => addPage()}
                  >
                    {t('Add a page')}
                  </button>
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    disabled={project.pages.length <= 1}
                    onClick={() => void removeLastPage()}
                  >
                    {t('Delete last page')}
                  </button>
                </div>
              </div>
            ) : null}

            <div className="page-strip">
              {project.pages.map((page, index) => {
                const isActive = page.id === selectedPage.id;
                const pagePositionLabel = t('Page %s').replace('%s', String(index + 1));

                return (
                  <Fragment key={page.id}>
                  {pageDropIndex === index ? <div className="page-chip page-chip--drop" aria-hidden="true" /> : null}
                  <article
                    className={`page-chip page-chip--theme-${page.theme} ${isActive ? 'is-active' : ''} ${
                      draggedPageId === page.id ? 'is-dragging' : ''
                    }`.trim()}
                    onClick={(event) => {
                      const target = event.target as HTMLElement | null;
                      if (target?.closest('button, a, input, textarea, select')) {
                        return;
                      }
                      selectPage(page.id);
                      setColorPickerPageId(null);
                    }}
                    onDragOver={(event) => {
                      if (!draggedPageId) {
                        return;
                      }
                      event.preventDefault();
                      const rect = event.currentTarget.getBoundingClientRect();
                      const after = event.clientX >= rect.left + rect.width / 2;
                      setDragOverPageId(page.id);
                      pageDropIndexRef.current = index + (after ? 1 : 0);
                      setPageDropIndex(pageDropIndexRef.current);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const draggedId = event.dataTransfer.getData('text/plain') || draggedPageId;
                      const fromIndex = project.pages.findIndex((entry) => entry.id === draggedId);
                      const insertIndex = pageDropIndexRef.current;
                      if (fromIndex >= 0 && insertIndex !== null) {
                        const target = insertIndex > fromIndex ? insertIndex - 1 : insertIndex;
                        if (target !== fromIndex) {
                          reorderPages(fromIndex, target);
                        }
                      }
                      setDraggedPageId(null);
                      setDragOverPageId(null);
                      pageDropIndexRef.current = null;
                      setPageDropIndex(null);
                    }}
                  >
                    <div className="page-chip__head">
                      <button
                        type="button"
                        className="page-chip__select"
                        draggable
                        title={t('Drag to reorder pages')}
                        onDragStart={(event) => {
                          setDraggedPageId(page.id);
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', page.id);
                        }}
                        onDragEnd={() => {
                          setDraggedPageId(null);
                          setDragOverPageId(null);
                          pageDropIndexRef.current = null;
                          setPageDropIndex(null);
                        }}
                        onClick={() => {
                          selectPage(page.id);
                          setColorPickerPageId(null);
                        }}
                      >
                        <span className="page-chip__index">{pagePositionLabel}</span>
                        <em>{t(getTemplateLabel(page.template, page.customTemplate))}</em>
                      </button>
                    </div>
                    <button
                      type="button"
                      className="page-chip__title"
                      title={page.title || t('Untitled page')}
                      onClick={() => {
                        selectPage(page.id);
                        setColorPickerPageId(null);
                      }}
                    >
                      {page.title || t('Untitled page')}
                    </button>
                    {isActive ? (
                      <div className="page-chip__actions" aria-label={t('Actions for %s').replace('%s', pagePositionLabel)}>
                        <button
                          type="button"
                          className="page-chip__action page-chip__action--layout"
                          title={t('Choose the layout for this page')}
                          aria-label={t('Choose the layout for this page')}
                          aria-haspopup="dialog"
                          onClick={(event) => {
                            event.stopPropagation();
                            selectPage(page.id);
                            openLayoutDialog();
                          }}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2.5" y="2.5" width="11" height="11" rx="1.4" />
                            <path d="M2.5 7h11M7 7v6.5" />
                          </svg>
                          <span>{t('Layout')}</span>
                        </button>
                        <button
                          type="button"
                          className="page-chip__action page-chip__color-action"
                          title={t('Paper color')}
                          aria-label={t('Paper color')}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (!isActive) {
                              selectPage(page.id);
                            }
                            if (colorPickerPageId === page.id) {
                              setColorPickerPageId(null);
                              setColorPickerAnchor(null);
                              return;
                            }
                            colorPickerButtonRef.current = event.currentTarget as HTMLElement;
                            setColorPickerAnchor(computeColorPickerAnchor((event.currentTarget as HTMLElement).getBoundingClientRect()));
                            setColorPickerPageId(page.id);
                          }}
                        >
                          <span
                            className={`page-chip__color-swatch theme-card__swatch--${page.theme}`}
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          type="button"
                          className="page-chip__action"
                          title={t('Duplicate page')}
                          aria-label={t('Duplicate page')}
                          onClick={duplicatePage}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.4" />
                            <path d="M10.5 5.5V4.2a1.2 1.2 0 0 0-1.2-1.2H4.2A1.2 1.2 0 0 0 3 4.2v5.1a1.2 1.2 0 0 0 1.2 1.2h1.3" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="page-chip__action"
                          title={t('Move page up')}
                          aria-label={t('Move page up')}
                          disabled={selectedPageIndex <= 0}
                          onClick={() => moveSelectedPage(-1)}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 10l4-4 4 4" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="page-chip__action"
                          title={t('Move page down')}
                          aria-label={t('Move page down')}
                          disabled={selectedPageIndex >= project.pages.length - 1}
                          onClick={() => moveSelectedPage(1)}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 6l4 4 4-4" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="page-chip__action page-chip__action--danger"
                          title={project.pages.length === 1 ? t('Keep at least one page') : t('Delete page')}
                          aria-label={project.pages.length === 1 ? t('Keep at least one page') : t('Delete page')}
                          disabled={project.pages.length === 1}
                          onClick={removeSelectedPage}
                        >
                          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M2.5 4.5h11M6 4.5V3.2h4v1.3M4 4.5l.6 8.2h6.8l.6-8.2M6.6 7v3.4M9.4 7v3.4" />
                          </svg>
                        </button>
                      </div>
                    ) : null}
                  </article>
                  </Fragment>
                );
              })}
              {pageDropIndex === project.pages.length ? (
                <div className="page-chip page-chip--drop" aria-hidden="true" />
              ) : null}
            </div>
          </section>

          <section className="editor-panel editor-panel--user-templates">
            <div className="editor-panel__toolbar">
              <span className="editor-panel__label">{t('My templates')}</span>
              <div className="editor-collapsible-meta">
                <span className="panel-tag">
                  {session ? countLabel(userTemplates.length, '1 saved', '%s saved') : t('Sign in')}
                </span>
                {session ? (
                  <Link
                    to="/account?section=templates"
                    className="button button--ghost button--micro"
                    aria-label={t('Manage templates')}
                    title={t('Manage templates')}
                  >
                    {t('Edit')}
                  </Link>
                ) : null}
              </div>
                        <PanelCollapseToggle />
            </div>
            {!session ? (
              <p className="panel-note">{t('Sign in to save reusable templates and reopen them as new folios.')}</p>
            ) : templateLibraryBusy ? (
              <p className="panel-note">{t('Loading saved templates...')}</p>
            ) : userTemplates.length ? (
              <div className="template-library-grid template-library-grid--editor">
                {userTemplates.map((template) => (
                  <article key={template.id} className="template-library-card">
                    <TemplateIssuePreview templatePayload={template.templatePayload} className="template-library-card__preview" />
                    <div className="template-library-card__body">
                      <div className="template-library-card__header">
                        <strong>{template.name}</strong>
                        <span className="admin-pill admin-pill--strong">
                          {countLabel(template.templatePayload.pages.length, '1 page', '%s pages')}
                        </span>
                      </div>
                      <p className="template-library-card__description">
                        {template.description || t('Reusable folio structure saved from your editor.')}
                      </p>
                      <p className="template-library-card__meta">
                        {t('%s pages · %s image areas')
                          .replace('%s', String(template.templatePayload.pages.length))
                          .replace('%s', String(countImageSlots(template.templatePayload.pages)))}
                      </p>
                      <p className="template-library-card__meta">
                        {template.preserveCopy ? t('Includes saved copy') : t('Structure and style only')}
                      </p>
                    </div>
                    <div className="template-library-card__actions">
                      <button
                        type="button"
                        className="button button--primary button--small"
                        disabled={templateActionBusyId === template.id}
                        onClick={() => void handleOpenUserTemplate(template)}
                      >
                        {templateActionBusyId === template.id ? t('Opening…') : t('Start new')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="panel-note">{t('Save the current folio as a template to reuse it across future projects.')}</p>
            )}
          </section>
        </aside>

        <main id="main-content" ref={editorStageRef} className="editor-stage" aria-label={t('Live page editor')}>
          <div className="editor-canvas" ref={canvasRef}>
            <div ref={sheetProbeRef} className="magazine-sheet-probe" aria-hidden="true" />
            <div className="magazine-sheet magazine-sheet--editor" style={previewStyle}>
              <MagazinePreview
                issue={project.issue}
                page={previewSelectedPage ?? selectedPage}
                onTextEditCommit={handleTextEditCommit}
                onRequestUpload={handleRequestUpload}
                assets={previewAssetsById}
                imageLoading="eager"
                frameRadius={project.frameRadius}
                pageNumber={selectedPageIndex + 1}
                selectedSlot={selectedSlot}
                interactive
                onSelectSlot={setSelectedSlot}
                onAssignDroppedAsset={assignAsset}
                onSwapSlots={handleSwapPageSlots}
                onUpdateCrop={updateSlotCrop}
                onCropMetricsChange={handleCropMetricsChange}
              />
            </div>
          </div>
        </main>

        <EditorContentSidebar
          assetDeleteBusy={assetDeleteBusy}
          assetDeleteTargetId={assetDeleteTargetId}
          assetMutationBusy={assetMutationBusy}
          assetRetryTargetId={assetRetryTargetId}
          assetUsageCounts={assetUsageCounts}
          assignAsset={assignAsset}
          canUploadAssets={canUploadAssets}
          clearAssetPlacements={clearAssetPlacements}
          clearSelectedSlot={clearSelectedSlot}
          commitZoomInputValue={commitZoomInputValue}
          currentCrop={currentCrop}
          focusAssetPlacement={focusAssetPlacement}
          handleDeleteAsset={handleDeleteAsset}
          onDeleteAssets={handleDeleteAssets}
          handleRetryAssetMirror={handleRetryAssetMirror}
          handleUploadFiles={handleUploadFilesWithLimit}
          failedUploadCount={failedUploads.length}
          onRetryFailedUploads={retryFailedUploads}
          importUrlBusy={importUrlBusy}
          onImportUrls={handleImportUrls}
          unalbumPhotos={remoteUnalbumPhotos}
          unalbumLoading={unalbumPhotos.loading}
          unalbumHasMore={Boolean(unalbumPhotos.nextCursor)}
          onLoadMoreUnalbum={unalbumPhotos.loadMore}
          onUseUnalbumPhoto={useUnalbumPhotoInFolio}
          handleZoomInputChange={handleZoomInputChange}
          libraryAssets={libraryAssets}
          nudgeSelectedCrop={nudgeSelectedCrop}
          nudgeSelectedScale={nudgeSelectedScale}
          projectAssetIds={projectAssetIds}
          removeUnusedAssetsFromIssue={removeUnusedAssetsFromIssue}
          resetZoomInputValue={resetZoomInputValue}
          selectedAsset={selectedAsset}
          selectedAssetId={selectedAssetId}
          selectedAssetPlacements={selectedAssetPlacements}
          selectedFrameLabel={selectedFrameLabel}
          selectedPage={selectedPage}
          selectedPagePositionLabel={selectedPagePositionLabel}
          selectedPageUsesBody={selectedPageUsesBody}
          selectedPageUsesDeck={selectedPageUsesDeck}
          selectedPageUsesKicker={selectedPageUsesKicker}
          selectedSlot={selectedSlot}
          unusedAssetCount={unusedAssetCount}
          updateSelectedCrop={updateSelectedCrop}
          updateSelectedPage={updateSelectedPage}
          uploadBusy={uploadBusy}
          uploadProgressDetail={uploadProgressDetail}
          uploadProgressLabel={uploadProgressLabel}
          uploadProgressPercent={uploadProgressPercent}
          uploadState={uploadState}
          zoomInputValue={zoomInputValue}
        />


        <EditorOperationsSidebar
          topSlot={(
            <EditorProjectPrimaryPanel
              title={project.title}
              hasContent={projectHasContent}
              subtitle={project.subtitle}
              issue={project.issue}
              onSubtitleChange={(value) => updateProject((current) => ({ ...current, subtitle: value }))}
              onIssueChange={(value) => updateProject((current) => ({ ...current, issue: value }))}
              modeTag={projectModeTag}
              saveActionLabel={saveActionLabel}
              saveDisabled={saveState === 'saving' || libraryBusy || exportActionBusy}
              newDraftDisabled={libraryBusy || exportActionBusy}
              onTitleChange={(value) => updateProject((current) => ({ ...current, title: value }))}
              onSaveProject={handleSaveRequest}
              onStartNewDraft={handleStartNewDraft}
              onOpenGuidedStudio={openGuidedStudio}
              onOpenAiArrange={openAiDialog}
              onOpenTemplatePacks={() => setTemplatePacksOpen(true)}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={undo}
              onRedo={redo}
            />
          )}
          shareSlot={sharePanelBody}
          archiveActionLabel={archiveActionLabel}
          authReady={authReady}
          exportActionBusy={exportActionBusy}
          exportActionLabel={exportActionLabel}
          guestUploadTransferBusy={guestUploadTransferBusy}
          hasGuestUploadAssets={hasGuestUploadAssets}
          libraryBusy={libraryBusy}
          onArchiveToggle={() => void handleArchiveToggle(!projectRecord?.archivedAt)}
          onCloseTemplateComposer={() => setTemplateComposerOpen(false)}
          onDuplicateProject={() => void handleDuplicateCurrentProject()}
          onOpenAccountPage={() => guardNavigation(openAccountPage)}
          onOpenAdminPage={() => guardNavigation(openAdminPage)}
          onSaveCurrentProjectAsTemplate={() => void handleSaveCurrentProjectAsTemplate()}
          onTemplatePreserveCopyChange={(value) => setTemplatePreserveCopy(value)}
          onTemplateSaveDescriptionChange={(value) => setTemplateSaveDescription(value)}
          onTemplateSaveKindChange={(kind) => setTemplateSaveKind(kind)}
          onTemplateSaveNameChange={(value) => setTemplateSaveName(value)}
          onToggleExportCenter={() => setExportCenterOpen((current) => !current)}
          onToggleTemplateComposer={toggleTemplateComposer}
          project={project}
          projectActionBusy={projectActionBusy}
          projectModeTag={projectModeTag}
          projectMutationLocked={legacyProjectReadOnly}
          projectRecord={projectRecord}
          saveConflict={saveConflict}
          onReloadLatest={() => window.location.reload()}
          selectedPagePositionLabel={selectedPagePositionLabel}
          sequenceLabel={sequenceLabel}
          session={session}
          statusText={statusText}
          templateComposerOpen={templateComposerOpen}
          templatePreserveCopy={templatePreserveCopy}
          templateSaveActionLabel={templateSaveActionLabel}
          templateSaveBusy={templateSaveBusy}
          templateSaveDescription={templateSaveDescription}
          templateSaveKind={templateSaveKind}
          templateSaveName={templateSaveName}
          updateFrameRadius={updateFrameRadius}
          updateProject={updateProject}
        />
      </div>

      {exportCenterOpen ? (
        <EditorExportCenter
          exportActionBusy={exportActionBusy}
          exportAdvisories={exportAdvisories}
          exportDialogState={exportDialogState}
          exportPreflightIssues={exportPreflightIssues}
          exportSettings={exportSettings}
          exportSubmitLabel={exportSubmitLabel}
          onClose={() => setExportCenterOpen(false)}
          onRequestCloseIfIdle={() => {
            if (!exportActionBusy) {
              setExportCenterOpen(false);
            }
          }}
          onRunExport={() => {
            if (pendingUnalbumPlacements.length) {
              setMessage(t('Wait until the UnAlbum photo finishes copying before exporting.'));
              return;
            }
            void handleRunExport();
          }}
          onRunPrint={() => void handlePrint()}
          onSelectPreflightIssue={(issue) => {
            setExportCenterOpen(false);
            if (!issue.pageId) {
              // Folio-level warnings (page parity, gutter) have no page to jump to.
              return;
            }
            setSelectedPageId(issue.pageId);
            setSelectedSlot(issue.slot ?? getInitialSlot(project.pages[issue.pageIndex]));
          }}
          updateExportSettings={updateExportSettings}
        />
      ) : null}

      {exportCaptureActive ? (
        <section
          ref={printStackRef}
          className="editor-print-stack is-export-capture-active"
          aria-hidden="true"
        >
          {project.pages.map((page, index) => (
            <div
              className="editor-print-page"
              key={page.id}
              ref={(node) => {
                printPageRefs.current[page.id] = node;
              }}
            >
              <div
                className="magazine-sheet magazine-sheet--print"
                style={buildProjectFontVars(project.fonts) as CSSProperties}
              >
                <MagazinePreview
                  issue={project.issue}
                  page={page}
                  assets={printAssetsById ?? assetsById}
                  imageLoading="eager"
                  imageDecoding="sync"
                  frameRadius={project.frameRadius}
                  pageNumber={index + 1}
                />
              </div>
            </div>
          ))}
        </section>
      ) : null}
      {colorPickerPageId && colorPickerAnchor && colorPickerPage
        ? createPortal(
            <div
              className="page-color-popover surface-popover"
              role="group"
              aria-label={t('Paper color')}
              style={{ left: colorPickerAnchor.left, top: colorPickerAnchor.top }}
            >
              <div className="page-color-popover__swatches">
                {pageThemeOrder.map((themeId) => (
                  <button
                    key={themeId}
                    type="button"
                    className={`page-color-popover__swatch theme-card__swatch--${themeId} ${
                      colorPickerPage.theme === themeId ? 'is-active' : ''
                    }`}
                    title={t(pageThemeMeta[themeId].label)}
                    aria-label={t(pageThemeMeta[themeId].label)}
                    aria-pressed={colorPickerPage.theme === themeId}
                    onClick={() => {
                      if (colorPickerPage.theme !== themeId) {
                        applyTheme(themeId, 'page');
                      }
                      setColorPickerPageId(null);
                      setColorPickerAnchor(null);
                    }}
                  >
                    {colorPickerPage.theme === themeId ? (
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
                onClick={() => {
                  applyTheme(colorPickerPage.theme, 'all');
                  setColorPickerPageId(null);
                  setColorPickerAnchor(null);
                }}
              >
                {t('Apply to all pages')}
              </button>
            </div>,
            document.body,
          )
        : null}

      {guidedMounted ? (
        <Suspense fallback={null}>
          <GuidedStudio
            open={guidedOpen}
            assets={libraryAssets}
            unalbumPhotos={remoteUnalbumPhotos}
            unalbumLoading={unalbumPhotos.loading}
            unalbumHasMore={Boolean(unalbumPhotos.nextCursor)}
            onLoadMoreUnalbum={unalbumPhotos.loadMore}
            onImportUnalbumPhoto={importUnalbumPhoto}
            onUploadPhotos={handleUploadFilesForStudio}
            onImportUrls={handleImportUrls}
            projectTitle={project.title}
            projectSubtitle={project.subtitle}
            issueMark={project.issue}
            theme={selectedPage?.theme ?? themeChoice}
            createPageId={createPageId}
            frameRadius={project.frameRadius}
            onFrameRadiusChange={updateFrameRadius}
            signedIn={Boolean(session)}
            onRequestSignIn={() =>
              navigate(`/auth?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`)
            }
            failedUploadCount={failedUploads.length}
            onRetryFailedUploads={retryFailedUploads}
            storageKey={projectId ?? 'new'}
            onApply={handleGuidedApply}
            onClose={() => setGuidedOpen(false)}
            onUseTemplates={() => {
              writeEditorEntryPreference('classic');
              setGuidedOpen(false);
              setTemplatePacksOpen(true);
            }}
          />
        </Suspense>
      ) : null}

          {layoutDialogOpen ? (
            <div
              className="layout-editor-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  setLayoutDialogOpen(false);
                }
              }}
            >
              <div
                ref={layoutDialogRef}
                className="layout-picker-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="layout-picker-title"
                tabIndex={-1}
              >
                <header className="layout-editor-header">
                  <div className="layout-editor-header__copy">
                    <p className="eyebrow">{t('Page layout')}</p>
                    <h2 id="layout-picker-title">{t(selectedTemplateLabel)}</h2>
                  </div>
                  <div className="layout-editor-header__meta">
                    <span className="panel-tag">{t('Page %s').replace('%s', String(selectedPageIndex + 1))}</span>
                    <CloseIconButton onClick={() => setLayoutDialogOpen(false)} />
                  </div>
                </header>
                <div className="layout-picker-dialog__body">{layoutPickerBody}</div>
                <div className="layout-picker-dialog__footer">
                  <button
                    type="button"
                    className="button button--ghost button--small layout-picker-dialog__new"
                    onClick={() => {
                      setLayoutDialogOpen(false);
                      openNewLayoutEditor();
                    }}
                  >
                    {t('New custom layout')}
                  </button>
                  {layoutPickerActions}
                </div>
              </div>
            </div>
          ) : null}

          {templatePacksOpen ? (
            <div
              className="layout-editor-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  setTemplatePacksOpen(false);
                }
              }}
            >
              <div
                ref={templatePacksDialogRef}
                className="layout-picker-dialog layout-picker-dialog--packs"
                role="dialog"
                aria-modal="true"
                aria-labelledby="template-packs-title"
                tabIndex={-1}
              >
                <header className="layout-editor-header">
                  <div className="layout-editor-header__copy">
                    <p className="eyebrow">{t('Project templates')}</p>
                    <h2 id="template-packs-title">{t('Built-in folio starters')}</h2>
                  </div>
                  <div className="layout-editor-header__meta">
                    <span className="panel-tag">{projectTemplateSectionTag}</span>
                    <CloseIconButton onClick={() => setTemplatePacksOpen(false)} />
                  </div>
                </header>
                <div className="layout-picker-dialog__body layout-picker-dialog__body--packs">{projectPacksBody}</div>
              </div>
            </div>
          ) : null}

          {templateHoverPreview ? (
            <div
              className="template-hover-preview"
              style={{
                left: `${templateHoverPreview.left}px`,
                top: `${templateHoverPreview.top}px`,
              }}
              aria-hidden="true"
            >
              <div className="template-hover-preview__meta">
                <span>{t(hoveredTemplateLabel)}</span>
                <p>{t(hoveredTemplateDescription)}</p>
                {hoveredTemplateUseCase ? (
                  <small>
                    {t('Recommended for')} · {t(hoveredTemplateUseCase)}
                  </small>
                ) : null}
              </div>
            </div>
          ) : null}

      {aiDialogMounted ? (
        <Suspense fallback={null}>
          <AiArrangeDialog
            open={aiDialogOpen}
            maxPhotos={Math.min(50, aiPhotoCapacity)}
            onApply={handleApplyAiPlan}
            onClose={() => setAiDialogOpen(false)}
            onImportUrls={handleImportUrls}
            onUploadPhotos={handleUploadFilesForStudio}
            uploadCompleted={uploadState.completedFiles}
            uploadTotal={uploadState.totalFiles}
            uploadProgressPercent={uploadProgressPercent}
            availableAssets={libraryAssets}
            unalbumPhotos={remoteUnalbumPhotos}
            unalbumLoading={unalbumPhotos.loading}
            unalbumHasMore={Boolean(unalbumPhotos.nextCursor)}
            onLoadMoreUnalbum={unalbumPhotos.loadMore}
            onImportUnalbumPhoto={importUnalbumPhoto}
            existingPages={aiExistingPages}
          />
        </Suspense>
      ) : null}


      {layoutEditor ? (
        <LayoutEditorDialog
          mode={layoutEditor.mode}
          initialTemplate={layoutEditor.template}
          initialName={layoutEditor.name}
          onClose={() => setLayoutEditor(null)}
          onDelete={layoutEditor.mode === 'edit' ? () => void handleDeleteLayoutEditor() : undefined}
          onSave={handleSaveLayoutEditor}
        />
      ) : null}
    </div>
  );
}
