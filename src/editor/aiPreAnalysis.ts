import { analyzeAiPhotos } from './api';
import { assetCacheKey, readCachedProfile, writeCachedProfile, type AiPhotoProfile } from './aiCache';
import { getAssetSource } from './assetResources';
import { createThumbnail, loadImageElement } from './thumbnails';
import type { Asset } from './types';

/**
 * Background pre-analysis queue.
 *
 * Every newly uploaded photo is analysed once, in small batches, and the
 * profile (description, scene/style/colour tags, subject box, aspect) is kept
 * in IndexedDB. Fast mode then sends the profile instead of the pixels, so the
 * first arrangement of a fresh upload does not wait for analysis.
 *
 * The queue is deliberately conservative: one batch at a time, only while the
 * tab is visible, and it stops for the session as soon as the server says the
 * account cannot analyse (signed out, AI disabled, rate limited).
 */

const BATCH_SIZE = 8;
const IDLE_DELAY_MS = 400;

const queue = new Map<string, Asset>();
const inFlight = new Set<string>();
let running = false;
let suspended = false;
let startedAt = 0;
// AI analysis only runs for signed-in users; the editor sets this as the
// shared session comes and goes. It starts enabled so a signed-in session can
// immediately re-analyse a restored draft; the first guest render disables it
// before any request leaves the page.
let aiFeaturesEnabled = true;

export type AiProfileListener = (asset: Asset, profile: AiPhotoProfile) => void;
const profileListeners = new Set<AiProfileListener>();

/**
 * Lets the editor copy a finished profile onto the asset record, so the
 * description is saved with the folio and survives a reload or another device
 * instead of living only in IndexedDB.
 */
export function subscribeAiProfiles(listener: AiProfileListener) {
  profileListeners.add(listener);
  return () => {
    profileListeners.delete(listener);
  };
}

function fastModeEnabled() {
  try {
    return window.localStorage.getItem('finalfolio-ai-fast-mode') !== '0';
  } catch {
    return true;
  }
}

function delay(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

/** Signed-in state gates every background AI call. */
export function setAiFeaturesEnabled(enabled: boolean) {
  if (aiFeaturesEnabled === enabled) {
    return;
  }
  aiFeaturesEnabled = enabled;
  if (!enabled) {
    queue.clear();
    suspended = true;
    return;
  }
  suspended = false;
}

/** Queue assets for background analysis; duplicates and cached ones are skipped. */
export function enqueueAiPreAnalysis(assets: Asset[]) {
  if (!aiFeaturesEnabled || suspended || !fastModeEnabled() || typeof window === 'undefined') {
    return;
  }
  let queued = 0;
  assets.forEach((asset) => {
    if (!asset?.id) {
      return;
    }
    const key = assetCacheKey(asset);
    if (queue.has(key) || inFlight.has(key)) {
      return;
    }
    queue.set(key, asset);
    queued += 1;
  });
  if (queued) {
    startedAt = startedAt || Date.now();
    void drain();
  }
}

/** Stop analysing for this session (called on auth loss or AI being off). */
export function suspendAiPreAnalysis() {
  suspended = true;
  queue.clear();
}

async function buildProfileInput(asset: Asset) {
  const key = assetCacheKey(asset);
  const cached = await readCachedProfile(key);
  if (cached) {
    return null;
  }
  const source = getAssetSource(asset, 'thumb') || getAssetSource(asset, 'preview') || asset.src;
  if (!source) {
    return null;
  }
  // Same-origin uploads and the S3 bucket both send CORS headers, so the
  // canvas stays readable and the thumbnail can be re-encoded locally.
  let image: HTMLImageElement;
  try {
    image = await loadImageElement(source, true);
  } catch {
    image = await loadImageElement(source);
  }
  const thumbnail = createThumbnail(image);
  return { key, asset, name: asset.name, ...thumbnail };
}

async function analyseBatch(
  batch: Array<{ key: string; asset: Asset; name: string; width: number; height: number; thumbnail: string }>,
) {
  const result = await analyzeAiPhotos(
    batch.map((item) => ({
      name: item.name,
      width: item.width,
      height: item.height,
      dataUrl: item.thumbnail,
    })),
  );
  result.profiles.forEach((profile) => {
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
    writeCachedProfile(target.key, nextProfile);
    profileListeners.forEach((listener) => {
      try {
        listener(target.asset, nextProfile);
      } catch {
        // A listener must never break the queue.
      }
    });
  });
}

async function drain() {
  if (running || suspended) {
    return;
  }
  running = true;
  try {
    while (queue.size && !suspended) {
      // One slow analysis must never compete with the layout request itself.
      if (document.visibilityState === 'hidden') {
        await delay(2_000);
        continue;
      }
      if (Date.now() - startedAt > 10 * 60_000) {
        queue.clear();
        break;
      }
      const entries = Array.from(queue.entries()).slice(0, BATCH_SIZE);
      entries.forEach(([key]) => {
        queue.delete(key);
        inFlight.add(key);
      });
      try {
        const inputs = [];
        for (const [key, asset] of entries) {
          const input = await buildProfileInput(asset);
          if (input) {
            inputs.push(input);
          }
        }
        if (inputs.length && !suspended && aiFeaturesEnabled) {
          await analyseBatch(inputs);
        }
      } catch (error) {
        const status = (error as { status?: number }).status;
        // Signed out, AI disabled or over the analysis budget: stop cleanly
        // instead of hammering the endpoint for the rest of the session.
        if (status === 401 || status === 403 || status === 429) {
          suspendAiPreAnalysis();
        }
        // Other failures (network blips) simply drop this batch; the dialog
        // still analyses on demand when the user generates a plan.
      } finally {
        entries.forEach(([key]) => inFlight.delete(key));
      }
      if (queue.size) {
        await delay(IDLE_DELAY_MS);
      }
    }
  } finally {
    running = false;
  }
}

/**
 * Copy needs one written description per photo. The queue above fills them in
 * the background as photos are selected; this helper is the foreground check:
 * it enqueues anything still missing (even when "reuse analysis" is off, since
 * copy never sends pixels) and reports progress until every asset has a profile
 * or the budget runs out.
 */
export async function ensureAiProfiles(
  assets: Asset[],
  {
    onProgress,
    signal,
    timeoutMs = 60_000,
  }: {
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<{ total: number; ready: number }> {
  if (typeof window === 'undefined') {
    return { total: 0, ready: 0 };
  }
  const unique = new Map<string, Asset>();
  assets.forEach((asset) => {
    if (asset?.id) {
      unique.set(assetCacheKey(asset), asset);
    }
  });
  const entries = Array.from(unique.entries());
  if (!entries.length) {
    return { total: 0, ready: 0 };
  }

  const countReady = async () => {
    let ready = 0;
    for (const [key] of entries) {
      if (await readCachedProfile(key)) {
        ready += 1;
      }
    }
    return ready;
  };

  let ready = await countReady();
  onProgress?.(ready, entries.length);
  if (ready === entries.length) {
    return { total: entries.length, ready };
  }

  if (!suspended) {
    let queued = 0;
    entries.forEach(([key, asset]) => {
      if (queue.has(key) || inFlight.has(key)) {
        return;
      }
      queue.set(key, asset);
      queued += 1;
    });
    if (queued) {
      startedAt = startedAt || Date.now();
      void drain();
    }
  }

  const deadline = Date.now() + timeoutMs;
  while (ready < entries.length && Date.now() < deadline && !suspended) {
    await wait(500, signal);
    const next = await countReady();
    if (next !== ready) {
      ready = next;
      onProgress?.(ready, entries.length);
    }
  }
  return { total: entries.length, ready };
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
