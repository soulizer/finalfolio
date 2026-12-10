import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a failed upload stays visible and can be retried in place', async ({ page }) => {
  await signIn(page, '/editor');

  let allowUploads = false;
  await page.route('**/api/uploads', async (route) => {
    if (!allowUploads) {
      await route.fulfill({
        status: 500,
        json: { error: 'Storage is busy. Try again in a moment.' },
      });
      return;
    }
    await route.continue();
  });

  await page.locator('.upload-button input[type="file"]').setInputFiles({
    name: 'retry-photo.png',
    mimeType: 'image/png',
    buffer: fs.readFileSync(path.resolve('public/icon-192.png')),
  });

  // The failure does not vanish with the progress panel: the library keeps the
  // file and offers one retry.
  const retry = page.locator('.upload-retry');
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await expect(retry).toContainText('1 photo did not upload.');

  allowUploads = true;
  const before = await page.locator('.asset-tile').count();
  await retry.getByRole('button', { name: 'Retry' }).click();

  await expect(page.locator('.upload-retry')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('.asset-tile')).toHaveCount(before + 1, { timeout: 30_000 });
});
