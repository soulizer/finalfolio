import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createObjectStorageStore } from '../server/objectStorage.js';
import { createSecurityStore } from '../server/security.js';

/**
 * Fills the ThumbHash preview for uploads that were mirrored before placeholder
 * support existed. Each entry asks the public object URL for `?fmt=thumbhash`
 * and stores the short string in the sync index; the browser decodes it into a
 * blurred preview while the real photo loads.
 */

function readOption(args, name, fallback) {
  const index = args.indexOf(name);
  if (index === -1 || index === args.length - 1) {
    return fallback;
  }

  return args[index + 1];
}

const args = process.argv.slice(2);
const defaultDataRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const dataRoot = readOption(args, '--data-root', process.env.FINALFOLIO_DATA_ROOT ?? defaultDataRoot);
const limit = Math.max(0, Number(readOption(args, '--limit', '0')) || 0);
const force = args.includes('--force');

const securityStore = createSecurityStore({ ...(dataRoot ? { dataRoot } : {}) });
const objectStorageStore = createObjectStorageStore({
  ...(dataRoot ? { dataRoot } : {}),
  securityStore,
});

const syncIndex = await objectStorageStore.readSyncIndex();
const targets = Object.entries(syncIndex.uploads)
  .filter(([, entry]) => entry?.status === 'remote' && entry.thumb?.publicUrl)
  .filter(([, entry]) => force || !entry.thumbhash)
  .map(([filename]) => filename)
  .sort();

const selected = limit > 0 ? targets.slice(0, limit) : targets;
const result = {
  scanned: selected.length,
  updated: 0,
  missing: 0,
  failed: [],
};

// Sequential on purpose: the sync index is a read-modify-write JSON file, so
// parallel workers would clobber each other's writes.
for (const filename of selected) {
  try {
    const thumbhash = await objectStorageStore.refreshThumbhash(filename);
    if (thumbhash) {
      result.updated += 1;
    } else {
      result.missing += 1;
    }
  } catch (error) {
    result.failed.push({
      filename,
      message: error instanceof Error ? error.message : 'Unknown ThumbHash failure.',
    });
  }
}

console.log(JSON.stringify(result, null, 2));
