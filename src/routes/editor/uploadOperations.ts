import type { NavigateFunction } from 'react-router-dom';
import {
  type AccountUploadListItem,
  type UploadRequestProgress,
  uploadAssets,
  requestDirectUpload,
  completeDirectUpload,
  type UserSession,
} from '../../editor/api';
import { countLabel, translate } from '../../i18n';
import { getUserPrimaryIdentity } from '../../editor/identity';
import { optimizeUploadFiles, type PreparedUploadItem, readImageIntrinsicSize } from '../../editor/imageOptimization';
import {
  isPersistedDraftUploadSource,
  readPersistedDraftUploadFile,
  removeAssetsFromProject,
  removePersistedDraftUpload,
  writePersistedDraftUpload,
} from '../../editor/storage';
import type { Asset, ProjectState } from '../../editor/types';
import { enqueueAiPreAnalysis } from '../../editor/aiPreAnalysis';
import { buildTermsPath } from '../../legal/terms';
import { hydrateOwnedUploadAsset } from './projectPersistence';
import { createIdleUploadState, updateUploadQueueItem, type UploadState } from './uploadState';

type SetProjectState = (value: ProjectState | ((current: ProjectState) => ProjectState)) => void;
type UpdateProject = (updater: (current: ProjectState) => ProjectState) => void;
type SetUploadState = (value: UploadState | ((current: UploadState) => UploadState)) => void;
type SetMessage = (message: string | null) => void;

type PromoteGuestDraftUploadsOptions = {
  guestAssets: Asset[];
  setProject: SetProjectState;
  setUploadState: SetUploadState;
  isCancelled: () => boolean;
};

type PromoteGuestDraftUploadsResult = {
  completedFiles: number;
  failedFiles: number;
  cancelled: boolean;
};

type UploadFilesIntoProjectOptions = {
  files: File[];
  navigate: NavigateFunction;
  session: UserSession | null;
  setMessage: SetMessage;
  setUploadState: SetUploadState;
  updateProject: UpdateProject;
  /**
   * Receives the files that failed, in upload order, so the caller can offer a
   * retry. Failures were only visible in a transient message before; once the
   * progress panel closed there was no way back to the file.
   */
  onFailures?: (failed: File[]) => void;
};

type CreateEditorUploadActionsOptions = {
  navigate: NavigateFunction;
  session: UserSession | null;
  setProject: SetProjectState;
  setMessage: SetMessage;
  setUploadState: SetUploadState;
  updateProject: UpdateProject;
};

type ReconcileDraftOwnedUploadsResult = {
  project: ProjectState;
  didChange: boolean;
  message: string | null;
};

function createGuestDraftUploadId() {
  return `guest-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`}`;
}

function createGuestDraftUploadAsset(preparedItem: PreparedUploadItem, assetId = createGuestDraftUploadId()): Asset {
  const src = URL.createObjectURL(preparedItem.file);
  const originalVariant = {
    src,
    width: preparedItem.width,
    height: preparedItem.height,
    bytes: preparedItem.file.size,
    mimeType: preparedItem.file.type,
  };

  return {
    id: assetId,
    name: preparedItem.file.name,
    src,
    note: '',
    width: preparedItem.width,
    height: preparedItem.height,
    bytes: preparedItem.file.size,
    mimeType: preparedItem.file.type,
    variants: {
      original: originalVariant,
      preview: originalVariant,
      thumb: originalVariant,
    },
    delivery: {
      state: 'local',
    },
    lastUsedAt: null,
  };
}

function replaceProjectAsset(project: ProjectState, currentAssetId: string, nextAsset: Asset) {
  let assetReplaced = false;
  const nextAssets = project.assets.map((asset) => {
    if (asset.id !== currentAssetId) {
      return asset;
    }

    assetReplaced = true;
    return nextAsset;
  });

  if (!assetReplaced) {
    return project;
  }

  const nextPages = project.pages.map((page) => {
    let pageChanged = false;
    const nextSlots = Object.fromEntries(
      Object.entries(page.slots).map(([slot, assetId]) => {
        if (assetId !== currentAssetId) {
          return [slot, assetId];
        }

        pageChanged = true;
        return [slot, nextAsset.id];
      }),
    );

    return pageChanged
      ? {
          ...page,
          slots: nextSlots,
        }
      : page;
  });

  return {
    ...project,
    assets: nextAssets,
    pages: nextPages,
  };
}

async function readGuestDraftUploadFile(asset: Asset) {
  const persistedFile = await readPersistedDraftUploadFile(asset.id, {
    fallbackName: asset.name,
    fallbackType: asset.mimeType,
  });
  if (persistedFile) {
    return persistedFile;
  }

  if (!asset.src.startsWith('blob:')) {
    return null;
  }

  try {
    const response = await fetch(asset.src);
    if (!response.ok) {
      return null;
    }

    const blob = await response.blob();
    return new File([blob], asset.name || `${asset.id}.jpg`, {
      type: asset.mimeType || blob.type || 'application/octet-stream',
      lastModified: Date.now(),
    });
  } catch {
    return null;
  }
}

function redirectToTerms(navigate: NavigateFunction) {
  navigate(buildTermsPath(`${window.location.pathname}${window.location.search}${window.location.hash}`), { replace: true });
}

export function isServerBackedUploadAsset(asset: Asset) {
  return asset.src.startsWith('/uploads/');
}

export function isEphemeralDraftUploadAsset(asset: Asset) {
  return asset.src.startsWith('blob:');
}

export function isGuestDraftUploadAsset(asset: Asset) {
  return isEphemeralDraftUploadAsset(asset) || isPersistedDraftUploadSource(asset.src);
}

export function stripServerBackedUploadsFromDraft(project: ProjectState) {
  return removeAssetsFromProject(
    project,
    project.assets.filter(isServerBackedUploadAsset).map((asset) => asset.id),
  );
}

export function createAssetFromOwnedUpload(upload: AccountUploadListItem): Asset {
  const originalMimeType = upload.original?.mimeType ?? upload.preview?.mimeType ?? upload.thumb?.mimeType ?? undefined;
  const originalVariant = upload.original ?? {
    src: upload.src,
    ...(upload.width ? { width: upload.width } : {}),
    ...(upload.height ? { height: upload.height } : {}),
    ...(upload.bytes ? { bytes: upload.bytes } : {}),
    ...(originalMimeType ? { mimeType: originalMimeType } : {}),
  };

  return {
    id: upload.assetId,
    name: upload.name || upload.filename,
    src: upload.src,
    note: upload.note,
    ...(upload.width ? { width: upload.width } : {}),
    ...(upload.height ? { height: upload.height } : {}),
    ...(upload.bytes ? { bytes: upload.bytes } : {}),
    ...(originalMimeType ? { mimeType: originalMimeType } : {}),
    variants: {
      original: originalVariant,
      preview: upload.preview ?? null,
      thumb: upload.thumb ?? null,
    },
    delivery: upload.delivery,
    lastUsedAt: upload.lastUsedAt ?? null,
    ...(upload.analysis ? { analysis: upload.analysis } : {}),
    ...(upload.unalbumId ? { unalbumId: upload.unalbumId } : {}),
  };
}

export function createRecoveredGuestUploadTransferState(guestAssets: Asset[]): UploadState {
  return {
    ...createIdleUploadState(),
    phase: 'uploading',
    totalFiles: guestAssets.length,
    currentFileIndex: 1,
    currentFileName: guestAssets[0]?.name ?? '',
    originalBytes: guestAssets.reduce((total, asset) => total + (asset.bytes ?? 0), 0),
    optimizedBytes: guestAssets.reduce((total, asset) => total + (asset.bytes ?? 0), 0),
    currentFileTotalBytes: Math.max(guestAssets[0]?.bytes ?? 0, 1),
    queue: guestAssets.map((asset) => ({
      id: asset.id,
      name: asset.name,
      state: 'queued',
      error: null,
    })),
  };
}

export function createRecoveredGuestUploadTransferIntro(guestAssets: Asset[], session: UserSession) {
  return translate('Restored %s. Attaching them to %s now...')
    .replace('%s', countLabel(guestAssets.length, '1 local photo', '%s local photos'))
    .replace('%s', getUserPrimaryIdentity(session));
}

export function createRecoveredGuestUploadTransferSummary(
  result: PromoteGuestDraftUploadsResult,
  session: UserSession,
) {
  if (result.failedFiles > 0) {
    return result.completedFiles > 0
      ? translate('Attached %s to your account. %s still need attention.')
          .replace('%s', countLabel(result.completedFiles, '1 recovered photo', '%s recovered photos'))
          .replace('%s', countLabel(result.failedFiles, '1 photo', '%s photos'))
      : translate('Recovered local photos are still here, but %s could not be attached to your account automatically.').replace(
          '%s',
          countLabel(result.failedFiles, '1 photo', '%s photos'),
        );
  }

  return translate('Attached %s to %s. You can save this folio now.')
    .replace('%s', countLabel(result.completedFiles, '1 recovered photo', '%s recovered photos'))
    .replace('%s', getUserPrimaryIdentity(session));
}

export async function promoteGuestDraftUploads({
  guestAssets,
  setProject,
  setUploadState,
  isCancelled,
}: PromoteGuestDraftUploadsOptions): Promise<PromoteGuestDraftUploadsResult> {
  let completedFiles = 0;
  let failedFiles = 0;

  for (let index = 0; index < guestAssets.length; index += 1) {
    const guestAsset = guestAssets[index];
    const nextFileName = guestAssets[index + 1]?.name ?? '';

    if (isCancelled()) {
      return {
        completedFiles,
        failedFiles,
        cancelled: true,
      };
    }

    try {
      setUploadState((current) => ({
        ...current,
        phase: 'uploading',
        currentFileIndex: index + 1,
        currentFileName: guestAsset.name,
        completedFiles,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: Math.max(guestAsset.bytes ?? 0, 1),
        queue: updateUploadQueueItem(current.queue, guestAsset.id, {
          state: 'uploading',
          error: null,
        }),
      }));

      const file = await readGuestDraftUploadFile(guestAsset);
      if (!file) {
        throw new Error('Missing local draft upload payload.');
      }
      const intrinsicSize = guestAsset.width && guestAsset.height ? null : await readImageIntrinsicSize(file);
      const uploadWidth = guestAsset.width ?? intrinsicSize?.width ?? 1;
      const uploadHeight = guestAsset.height ?? intrinsicSize?.height ?? 1;

      const uploads = await uploadAssets(
        [file],
        [
          {
            width: uploadWidth,
            height: uploadHeight,
          },
        ],
        (progress: UploadRequestProgress) => {
          setUploadState((current) => ({
            ...current,
            phase: 'uploading',
            currentFileIndex: index + 1,
            currentFileName: guestAsset.name,
            completedFiles,
            currentFileLoadedBytes: progress.loadedBytes,
            currentFileTotalBytes: progress.totalBytes,
            queue: updateUploadQueueItem(current.queue, guestAsset.id, {
              state: 'uploading',
              error: null,
            }),
          }));
        },
      );
      const uploadedAsset = uploads[0];
      if (!uploadedAsset) {
        throw new Error('The upload completed without returning an asset record.');
      }

      const hydratedUpload = {
        ...uploadedAsset,
        width: guestAsset.width ?? uploadedAsset.width ?? uploadWidth,
        height: guestAsset.height ?? uploadedAsset.height ?? uploadHeight,
      };

      setProject((current) => replaceProjectAsset(current, guestAsset.id, hydratedUpload));
      await removePersistedDraftUpload(guestAsset.id).catch(() => null);
      enqueueAiPreAnalysis([hydratedUpload]);

      completedFiles += 1;
      setUploadState((current) => ({
        ...current,
        phase: index + 1 < guestAssets.length ? 'uploading' : 'idle',
        completedFiles,
        currentFileIndex: index + 1 < guestAssets.length ? index + 2 : 0,
        currentFileName: nextFileName,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: 0,
        queue: updateUploadQueueItem(current.queue, guestAsset.id, {
          state: 'complete',
          error: null,
        }),
      }));
    } catch (error) {
      failedFiles += 1;
      const errorMessage = error instanceof Error ? error.message : 'Unable to attach this recovered photo.';
      setUploadState((current) => ({
        ...current,
        phase: index + 1 < guestAssets.length ? 'uploading' : 'idle',
        completedFiles,
        currentFileIndex: index + 1 < guestAssets.length ? index + 2 : 0,
        currentFileName: nextFileName,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: 0,
        queue: updateUploadQueueItem(current.queue, guestAsset.id, {
          state: 'failed',
          error: errorMessage,
        }),
      }));
    }
  }

  return {
    completedFiles,
    failedFiles,
    cancelled: false,
  };
}

/**
 * Upload one optimized file straight to object storage when the server offers a
 * presigned ticket. Returns null when direct upload is unavailable or fails, so
 * the caller can fall back to the proxied multipart route.
 */
async function uploadFileDirect(
  file: File,
  metadata: { width?: number | null; height?: number | null },
  onProgress: (progress: { loadedBytes: number; totalBytes: number }) => void,
): Promise<Asset | null> {
  try {
    const ticket = await requestDirectUpload({
      filename: file.name,
      contentType: file.type || 'image/jpeg',
      size: file.size,
    });
    if (!ticket.enabled || !ticket.url || !ticket.filename || !ticket.key) {
      return null;
    }
    await new Promise<void>((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('PUT', ticket.url as string);
      request.setRequestHeader('Content-Type', file.type || 'image/jpeg');
      request.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) {
          onProgress({ loadedBytes: event.loaded, totalBytes: event.total });
        }
      });
      request.addEventListener('load', () => {
        if (request.status >= 200 && request.status < 300) {
          resolve();
        } else {
          reject(new Error(`Direct upload failed (${request.status}).`));
        }
      });
      request.addEventListener('error', () => reject(new Error('Direct upload failed.')));
      request.send(file);
    });
    return await completeDirectUpload({
      filename: ticket.filename,
      key: ticket.key,
      originalName: file.name,
      width: metadata.width,
      height: metadata.height,
      bytes: file.size,
    });
  } catch {
    return null;
  }
}

export async function uploadFilesIntoProject({
  files,
  navigate,
  session,
  setMessage,
  setUploadState,
  updateProject,
  onFailures,
}: UploadFilesIntoProjectOptions) {
  const failedFileList: File[] = [];
  const guestMode = !session;
  const originalBytes = files.reduce((total, file) => total + file.size, 0);
  const queue = files.map((file, index) => ({
    id: `${Date.now()}-${index}-${file.name}`,
    name: file.name,
    state: 'queued' as const,
    error: null,
  }));
  let completedFiles = 0;
  let optimizedBytes = 0;
  let failedFiles = 0;
  const uploadedAssetsByIndex: Array<Asset | null> = Array.from({ length: files.length }, () => null);

  setUploadState({
    ...createIdleUploadState(),
    phase: 'preparing',
    totalFiles: files.length,
    currentFileIndex: 1,
    currentFileName: files[0].name,
    originalBytes,
    queue,
  });
  setMessage(
    translate(
      guestMode
        ? 'Adding %s to this local draft...'
        : 'Uploading %s...',
    ).replace('%s', countLabel(files.length, '1 photo', '%s photos')),
  );

  let nextUploadIndex = 0;
  const processFile = async (index: number) => {
    const file = files[index];
    const nextFileName = files[index + 1]?.name ?? '';
    const queueItemId = queue[index].id;

    try {
      setUploadState((current) => ({
        ...current,
        phase: 'preparing',
        currentFileIndex: index + 1,
        currentFileName: file.name,
        completedFiles,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: 0,
        queue: updateUploadQueueItem(current.queue, queueItemId, {
          state: 'preparing',
          error: null,
        }),
      }));

      const prepared = await optimizeUploadFiles([file]);
      const preparedItem = prepared.items[0];
      if (!preparedItem) {
        throw new Error('Unable to prepare this photo for upload.');
      }

      optimizedBytes += prepared.optimizedBytes;
      setUploadState((current) => ({
        ...current,
        phase: 'uploading',
        currentFileIndex: index + 1,
        currentFileName: file.name,
        completedFiles,
        optimizedBytes,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: Math.max(preparedItem.file.size, 1),
        queue: updateUploadQueueItem(current.queue, queueItemId, {
          state: 'uploading',
          error: null,
        }),
      }));

      if (guestMode) {
        const assetId = createGuestDraftUploadId();
        await writePersistedDraftUpload(assetId, preparedItem.file, {
          width: preparedItem.width,
          height: preparedItem.height,
        });
        const localAsset = createGuestDraftUploadAsset(preparedItem, assetId);
        uploadedAssetsByIndex[index] = localAsset;
        updateProject((current) => ({
          ...current,
          assets: [localAsset, ...current.assets],
        }));
        completedFiles += 1;
        setUploadState((current) => ({
          ...current,
          phase: index + 1 < files.length ? 'preparing' : 'idle',
          completedFiles,
          currentFileIndex: index + 1 < files.length ? index + 2 : 0,
          currentFileName: nextFileName,
          optimizedBytes,
          currentFileLoadedBytes: 0,
          currentFileTotalBytes: 0,
          queue: updateUploadQueueItem(current.queue, queueItemId, {
            state: 'complete',
            error: null,
          }),
        }));
        setMessage(
          translate('Added %s locally. %s/%s photos ready in this local draft.')
            .replace('%s', file.name)
            .replace('%s', String(completedFiles))
            .replace('%s', String(files.length)),
        );
        return;
      }

      const progressHandler = (progress: UploadRequestProgress) => {
        setUploadState((current) => ({
          ...current,
          phase: 'uploading',
          currentFileIndex: index + 1,
          currentFileName: file.name,
          completedFiles,
          optimizedBytes,
          currentFileLoadedBytes: progress.loadedBytes,
          currentFileTotalBytes: progress.totalBytes,
          queue: updateUploadQueueItem(current.queue, queueItemId, {
            state: 'uploading',
            error: null,
          }),
        }));
      };
      // Try the direct-to-object-storage path first; fall back to the proxied
      // multipart upload when the server has no storage configured.
      const directAsset = await uploadFileDirect(
        preparedItem.file,
        { width: preparedItem.width, height: preparedItem.height },
        progressHandler,
      );
      const uploadedAsset =
        directAsset ??
        (
          await uploadAssets(
            [preparedItem.file],
            [{ width: preparedItem.width, height: preparedItem.height }],
            progressHandler,
          )
        )[0];
      if (!uploadedAsset) {
        throw new Error('The upload completed without returning an asset record.');
      }

      const hydratedUpload = {
        ...uploadedAsset,
        width: preparedItem.width ?? uploadedAsset.width,
        height: preparedItem.height ?? uploadedAsset.height,
      };
      uploadedAssetsByIndex[index] = hydratedUpload;
      updateProject((current) => ({
        ...current,
        assets: [hydratedUpload, ...current.assets],
      }));
      // Analyse in the background so the first AI layout of a fresh upload
      // already has local profiles instead of waiting on the pixels.
      enqueueAiPreAnalysis([hydratedUpload]);
      completedFiles += 1;
      setUploadState((current) => ({
        ...current,
        phase: index + 1 < files.length ? 'preparing' : 'idle',
        completedFiles,
        currentFileIndex: index + 1 < files.length ? index + 2 : 0,
        currentFileName: nextFileName,
        optimizedBytes,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: 0,
        queue: updateUploadQueueItem(current.queue, queueItemId, {
          state: 'complete',
          error: null,
        }),
      }));
      setMessage(
        translate('Added %s. %s/%s photos ready in the library.')
          .replace('%s', file.name)
          .replace('%s', String(completedFiles))
          .replace('%s', String(files.length)),
      );
    } catch (error) {
      if ((error as Error & { code?: string })?.code === 'terms_required') {
        redirectToTerms(navigate);
        return;
      }

      failedFiles += 1;
      failedFileList.push(file);
      const errorMessage = error instanceof Error ? error.message : 'Upload failed.';
      setUploadState((current) => ({
        ...current,
        phase: index + 1 < files.length ? 'preparing' : 'idle',
        completedFiles,
        currentFileIndex: index + 1 < files.length ? index + 2 : 0,
        currentFileName: nextFileName,
        optimizedBytes,
        currentFileLoadedBytes: 0,
        currentFileTotalBytes: 0,
        queue: updateUploadQueueItem(current.queue, queueItemId, {
          state: 'failed',
          error: errorMessage,
        }),
      }));
      setMessage(translate('%s failed. Continuing with the remaining uploads.').replace('%s', file.name));
    }
  };

  const runWorker = async () => {
    while (true) {
      const index = nextUploadIndex;
      nextUploadIndex += 1;
      if (index >= files.length) {
        return;
      }
      await processFile(index);
    }
  };

  // Upload several photos at once: four workers keep the network busy without
  // flooding the browser or the server.
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, () => runWorker()));

  if (failedFileList.length) {
    onFailures?.(failedFileList);
  }

  if (failedFiles > 0) {
    setMessage(
      completedFiles > 0
        ? translate('%s added. %s failed without blocking the rest.')
            .replace('%s', countLabel(completedFiles, '1 photo', '%s photos'))
            .replace('%s', countLabel(failedFiles, '1 photo', '%s photos'))
        : translate('%s failed. No uploads were added.').replace(
            '%s',
            countLabel(failedFiles, '1 photo', '%s photos'),
          ),
    );
    return uploadedAssetsByIndex;
  }

  setMessage(
    guestMode
      ? translate('%s added locally for this session.').replace(
          '%s',
          countLabel(completedFiles, '1 photo', '%s photos'),
        )
      : translate('%s added.').replace('%s', countLabel(completedFiles, '1 photo', '%s photos')),
  );
  return uploadedAssetsByIndex;
}

export function createEditorUploadActions({
  navigate,
  session,
  setProject,
  setMessage,
  setUploadState,
  updateProject,
}: CreateEditorUploadActionsOptions) {
  function reconcileDraftOwnedUploads(ownedUploads: AccountUploadListItem[], { silent = false } = {}) {
    let nextMessage: string | null = null;

    setProject((current) => {
      const result = reconcileDraftOwnedUploadState(current, ownedUploads, { silent });
      nextMessage = result.message;
      return result.project;
    });

    if (nextMessage) {
      setMessage(nextMessage);
    }
  }

  async function handleUploadFiles(files: File[], options?: { onFailures?: (failed: File[]) => void }) {
    return uploadFilesIntoProject({
      files,
      navigate,
      session,
      setMessage,
      setUploadState,
      updateProject,
      ...(options?.onFailures ? { onFailures: options.onFailures } : {}),
    });
  }

  return {
    handleUploadFiles,
    reconcileDraftOwnedUploads,
  };
}

export function reconcileDraftOwnedUploadState(
  current: ProjectState,
  ownedUploads: AccountUploadListItem[],
  { silent = false }: { silent?: boolean } = {},
): ReconcileDraftOwnedUploadsResult {
  const uploadsById = new Map(ownedUploads.map((upload) => [upload.assetId, upload]));
  let message: string | null = null;
  let detectedFailure = false;

  const staleAssetIds = current.assets
    .filter((asset) => isServerBackedUploadAsset(asset) && !uploadsById.has(asset.id))
    .map((asset) => asset.id);
  const removal = staleAssetIds.length ? removeAssetsFromProject(current, staleAssetIds) : null;
  const baseProject = removal ? removal.project : current;
  let didChange = Boolean(removal?.removedAssetCount);

  const nextAssets = baseProject.assets.map((asset) => {
    const upload = uploadsById.get(asset.id);
    if (!upload) {
      return asset;
    }

    const nextAsset = hydrateOwnedUploadAsset(asset, upload);
    if (
      JSON.stringify(nextAsset.variants ?? null) === JSON.stringify(asset.variants ?? null) &&
      JSON.stringify(nextAsset.delivery ?? null) === JSON.stringify(asset.delivery ?? null) &&
      nextAsset.bytes === asset.bytes &&
      nextAsset.width === asset.width &&
      nextAsset.height === asset.height &&
      nextAsset.note === asset.note &&
      nextAsset.src === asset.src
    ) {
      return asset;
    }

    if (asset.delivery?.state !== 'failed' && upload.delivery.state === 'failed') {
      detectedFailure = true;
    }

    didChange = true;
    return nextAsset;
  });

  if (!didChange) {
    return {
      project: current,
      didChange: false,
      message: null,
    };
  }

  if (removal?.removedAssetCount && !silent) {
    message =
      removal.clearedPlacementCount > 0
        ? `Removed ${removal.removedAssetCount} unavailable photo${removal.removedAssetCount === 1 ? '' : 's'} from this draft and cleared ${removal.clearedPlacementCount} frame${removal.clearedPlacementCount === 1 ? '' : 's'}.`
        : `Removed ${removal.removedAssetCount} unavailable photo${removal.removedAssetCount === 1 ? '' : 's'} from this draft.`;
  } else if (detectedFailure && !silent) {
    message = 'One or more upload mirrors failed. Retry delivery from Account or Admin to restore remote access.';
  }

  return {
    project: {
      ...baseProject,
      assets: nextAssets,
    },
    didChange: true,
    message,
  };
}
