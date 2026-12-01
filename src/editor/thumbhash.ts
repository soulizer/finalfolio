import { thumbHashToDataURL } from 'thumbhash';

/**
 * ThumbHash previews come from Bitiful CoreIX (`?fmt=thumbhash` on the public
 * object URL). Decoding happens in the browser with no network round trip, so
 * a blurred version of the photo can paint on the very first frame while the
 * real file is still in flight.
 */

const MAX_CACHE_ENTRIES = 400;
const cache = new Map<string, string | null>();

function decodeBase64(value: string): Uint8Array | null {
  // ThumbHash uses standard base64, but accept the URL-safe alphabet too.
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function thumbhashToDataUrl(hash: string | null | undefined): string | null {
  if (typeof hash !== 'string' || !hash) {
    return null;
  }

  const cached = cache.get(hash);
  if (cached !== undefined) {
    return cached;
  }

  let dataUrl: string | null = null;
  const bytes = decodeBase64(hash);
  if (bytes) {
    try {
      dataUrl = thumbHashToDataURL(bytes);
    } catch {
      dataUrl = null;
    }
  }

  if (cache.size >= MAX_CACHE_ENTRIES) {
    cache.clear();
  }
  cache.set(hash, dataUrl);
  return dataUrl;
}
