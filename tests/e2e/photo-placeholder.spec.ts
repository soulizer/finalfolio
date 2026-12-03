import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { thumbHashToDataURL } from 'thumbhash';
import { signIn } from './helpers';

// A real ThumbHash string, served by Bitiful as `?fmt=thumbhash`.
const THUMBHASH = 'IRkWLYZ4doh+d4d/h4iIhYmAiAen';

test('a photo paints its blurred ThumbHash before the file arrives', async ({ page }) => {
  const expected = thumbHashToDataURL(Buffer.from(THUMBHASH, 'base64'));
  expect(expected.startsWith('data:image/png;base64,')).toBe(true);

  // The upload answers with a mirrored asset that carries a preview hash.
  await page.route('**/api/uploads', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 201,
      json: {
        assets: [
          {
            id: 'asset-thumbhash-1',
            name: 'blur-proof.png',
            src: '/slow-photo.png',
            note: '',
            width: 192,
            height: 192,
            placeholder: THUMBHASH,
            variants: {
              original: { src: '/slow-photo.png', width: 192, height: 192 },
              preview: { src: '/slow-photo.png' },
              thumb: { src: '/slow-photo.png' },
            },
          },
        ],
      },
    });
  });

  // Hold the real photo so the placeholder state can be observed.
  let releaseImage = () => {};
  const imageGate = new Promise<void>((resolve) => {
    releaseImage = resolve;
  });
  await page.route('**/slow-photo.png', async (route) => {
    await imageGate;
    await route.fulfill({ path: 'public/icon-192.png', contentType: 'image/png' });
  });

  await signIn(page, '/editor');
  const input = page.locator('.editor-panel--photos input[type="file"]');
  await input.setInputFiles({
    name: 'blur-proof.png',
    mimeType: 'image/png',
    buffer: fs.readFileSync('public/icon-192.png'),
  });

  const tile = page.locator('.asset-tile').filter({ hasText: 'blur-proof' });
  await expect(tile).toHaveCount(1);
  // The gallery lists the account library first; with a warm test account the
  // new upload can sit below the fold, and a lazy image would never request.
  await tile.scrollIntoViewIfNeeded();
  await expect(tile).toBeVisible();
  const preview = tile.locator('.photo-thumb__preview');
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute('src', expected);

  releaseImage();
  await expect(preview).toHaveCount(0, { timeout: 15_000 });
});
