import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const status = {
  enabled: true,
  prompt: 'Mock prompt for AI arrangement.',
  maxImages: 50,
  userTotalLimit: 5,
  dailyLimit: 2,
  usage: { total: 0, daily: 0, day: '2026-11-20' },
  remaining: { total: 5, daily: 2 },
};

test('the AI photo grid keeps its gaps instead of overlapping on narrow windows', async ({ page }) => {
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();

  const buffer = fs.readFileSync('public/icon-192.png');
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles(
    Array.from({ length: 8 }, (_, index) => ({ name: `grid-${index}.png`, mimeType: 'image/png', buffer })),
  );
  await expect(dialog.locator('.ai-library-item.is-selected')).toHaveCount(8, { timeout: 30_000 });

  for (const width of [1280, 1000, 900, 700, 520, 400, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const geometry = await page.evaluate(() => {
      const grid = document.querySelector<HTMLElement>('.ai-library-grid');
      if (!grid) {
        return null;
      }
      const styles = getComputedStyle(grid);
      const rects = Array.from(grid.querySelectorAll<HTMLElement>('.ai-library-item')).map((node) =>
        node.getBoundingClientRect(),
      );
      const overlaps: string[] = [];
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i];
          const b = rects[j];
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 0.5 && overlapY > 0.5) {
            overlaps.push(`${i}-${j}`);
          }
        }
      }
      return { gap: parseFloat(styles.columnGap), overlaps, count: rects.length };
    });

    expect(geometry, `grid present at ${width}px`).not.toBeNull();
    // The shared test library can hold photos from earlier specs, so only the
    // lower bound is meaningful here.
    expect(geometry!.count).toBeGreaterThanOrEqual(8);
    expect(geometry!.gap, `horizontal gap at ${width}px`).toBeGreaterThanOrEqual(10);
    expect(geometry!.overlaps, `tile overlap at ${width}px`).toEqual([]);
  }
});
