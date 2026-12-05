import type { Asset } from './types';

/** One URL per line; blank lines and duplicates are ignored. */
export function parseUrlLines(value: string): string[] {
  const seen = new Set<string>();
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .filter((line) => {
      if (seen.has(line)) {
        return false;
      }
      seen.add(line);
      return true;
    });
}

export type UrlImportResult = {
  assets: Asset[];
  /** URLs that failed, plus URLs skipped because the folio is full. */
  failedUrls: string[];
};
