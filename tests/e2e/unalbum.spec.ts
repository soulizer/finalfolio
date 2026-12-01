import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const account = {
  id: '42',
  username: 'lumen',
  displayName: 'Lumen Studio',
  avatarUrl: '',
  boundAt: '2026-11-20T08:00:00.000Z',
};

const unalbumPhoto = (index: number, analysis: 'ready' | 'pending' | null) => ({
  id: `ua-${index}`,
  filename: `ua-${index}.jpg`,
  name: `山间-${index}`,
  width: 1600,
  height: 1067,
  bytes: 240000,
  createdAt: '2026-11-19T10:00:00.000Z',
  analysis:
    analysis === 'ready'
      ? {
          status: 'ready',
          description: '晨雾中的山谷，远处有一排松树。',
          tags: ['山谷', '晨雾', '松树'],
          source: 'unalbum',
          analyzedAt: '2026-11-19T10:05:00.000Z',
        }
      : analysis === 'pending'
        ? { status: 'pending', description: '', tags: [] }
        : null,
  variants: {
    original: { url: '/icon-192.png', width: 1600, height: 1067, mimeType: 'image/png' },
    preview: { url: '/icon-192.png' },
    thumb: { url: '/icon-192.png' },
  },
});

const importedAsset = (id: string, name: string) => ({
  id: `upload-${id}`,
  name,
  src: '/icon-192.png',
  note: '',
  width: 1600,
  height: 1067,
  bytes: 240000,
  unalbumId: id,
  analysis: {
    description: '晨雾中的山谷，远处有一排松树。',
    tags: ['山谷', '晨雾', '松树'],
    source: 'unalbum',
  },
});

async function mockUnalbumPage(page: import('@playwright/test').Page) {
  const image = fs.readFileSync('public/icon-192.png');
  await page.route('**/api/unalbum/status', (route) =>
    route.fulfill({ json: { configured: true, bound: true, account } }),
  );
  await page.route('**/api/unalbum/photos**', (route) =>
    route.fulfill({
      json: { photos: [unalbumPhoto(0, 'ready'), unalbumPhoto(1, 'pending')], nextCursor: null, account },
    }),
  );
  await page.route('**/api/unalbum/thumb/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: image }),
  );
  await page.route('**/api/unalbum/import', async (route) => {
    const body = route.request().postDataJSON() as { ids: string[] };
    const id = body.ids[0];
    const name = id === 'ua-0' ? '山间-0' : '山间-1';
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({ json: { assets: [importedAsset(id, name)] } });
  });
}

test('UnAlbum stays hidden when the server is not configured', async ({ page }) => {
  await signIn(page, '/editor');
  await expect(page.locator('.editor-panel--photos')).toBeVisible();
  await expect(page.locator('.asset-tile--remote')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add from UnAlbum' })).toHaveCount(0);

  const status = await page.request.get('/api/unalbum/status');
  expect(status.ok()).toBe(true);
  expect(await status.json()).toEqual({ configured: false, bound: false, account: null });
});

test('published UnAlbum photos appear directly in the gallery and import on click', async ({ page }) => {
  await mockUnalbumPage(page);
  await signIn(page, '/editor');

  // No extra entry point: the photos are in the media library itself.
  const remote = page.locator('.asset-tile--remote');
  await expect(remote).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Add from UnAlbum' })).toHaveCount(0);
  await expect(page.locator('.unalbum-dialog')).toHaveCount(0);
  await expect(remote.first()).toContainText('From UnAlbum');
  await expect(remote.first().locator('img')).toHaveAttribute('src', /\/api\/unalbum\/thumb\/ua-0/);

  await remote.first().locator('.asset-tile__main').click();
  await expect(
    page.locator('.asset-tile').filter({ hasNot: page.locator('.asset-tile--remote') }).filter({ hasText: '山间-0' }),
  ).toHaveCount(1);
  await expect(remote).toHaveCount(1);
});

test('an UnAlbum photo fills the selected frame while it copies', async ({ page }) => {
  await mockUnalbumPage(page);
  await signIn(page, '/editor');
  const remote = page.locator('.asset-tile--remote');
  await expect(remote).toHaveCount(2);

  // Select a frame, then click the UnAlbum photo: the preview must appear
  // immediately, with the real asset swapped in when the copy finishes.
  await page.locator('.asset-frame').first().click();
  await remote.first().locator('.asset-tile__main').click();

  await expect(page.locator('.asset-frame__pending')).toBeVisible();
  const frame = page.locator('.asset-frame').first();
  await expect(frame.locator('img')).toHaveAttribute('src', /\/api\/unalbum\/thumb\/ua-0/);
  await expect(page.locator('.asset-frame__pending')).toHaveCount(0, { timeout: 20_000 });
  await expect(frame.locator('img')).toHaveAttribute('src', '/icon-192.png');
});

test('AI arrangement lists UnAlbum photos inline and imports on selection', async ({ page }) => {
  await page.route('**/api/ai/status', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        prompt: 'Mock prompt.',
        maxImages: 50,
        userTotalLimit: 5,
        dailyLimit: 2,
        usage: { total: 0, daily: 0, day: '2026-11-20' },
        remaining: { total: 5, daily: 2 },
      },
    }),
  );
  await mockUnalbumPage(page);
  await signIn(page, '/editor');
  await expect(page.locator('.asset-tile--remote')).toHaveCount(2);

  await page.locator('.editor-project-action--ai').click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Use photos from UnAlbum' })).toHaveCount(0);

  const remote = dialog.locator('.ai-library-item--remote');
  await expect(remote).toHaveCount(2);
  await remote.first().click();
  await expect(dialog.locator('.ai-library-item.is-selected').filter({ hasText: '山间-0' })).toHaveCount(1);
  await expect(remote).toHaveCount(1);
});

test('UnAlbum photos in the AI picker show an importing state and batch-select', async ({ page }) => {
  await page.route('**/api/ai/status', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        prompt: 'Mock prompt.',
        maxImages: 50,
        userTotalLimit: 5,
        dailyLimit: 2,
        usage: { total: 0, daily: 0, day: '2026-11-20' },
        remaining: { total: 5, daily: 2 },
      },
    }),
  );
  await mockUnalbumPage(page);
  // Hold the copy long enough to observe the importing state.
  await page.route('**/api/unalbum/import', async (route) => {
    const body = route.request().postDataJSON() as { ids: string[] };
    const id = body.ids[0];
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fulfill({ json: { assets: [importedAsset(id, id === 'ua-0' ? '山间-0' : '山间-1')] } });
  });

  await signIn(page, '/editor');
  await page.locator('.editor-project-action--ai').click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();

  const remote = dialog.locator('.ai-library-item--remote');
  await expect(remote).toHaveCount(2);
  const first = remote.filter({ hasText: '山间-0' });
  const second = remote.filter({ hasText: '山间-1' });
  const generate = dialog.locator('.ai-dialog__footer .button--primary');

  // Clicking copies the photo into the library and says so, instead of
  // silently turning the tile into a selection.
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(first.locator('.ai-library-item__importing')).toBeVisible();
  await expect(first.locator('.ai-library-item__importing')).toContainText('Importing');
  await expect(generate).toHaveText('Importing…');
  await expect(generate).toBeDisabled();

  // Unimported photos take part in a batch selection like any other tile.
  await second.click({ modifiers: ['Control'] });
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(second.locator('.ai-library-item__importing')).toBeVisible();

  // Both land as selected photos and the button becomes usable again.
  await expect(dialog.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 20_000 });
  await expect(dialog.locator('.ai-library-item--remote')).toHaveCount(0);
  await expect(generate).toHaveText('Generate plans');
  await expect(generate).toBeEnabled();
});

test('auth page offers UnAlbum sign-in only when configured', async ({ page }) => {
  await page.route('**/api/unalbum/status', (route) =>
    route.fulfill({ json: { configured: true, bound: false, account: null } }),
  );
  await page.route('**/api/unalbum/login', (route) =>
    route.fulfill({ json: { authorizeUrl: 'https://unalbum.example/oauth/authorize?state=test' } }),
  );
  await page.route('https://unalbum.example/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>UnAlbum authorize</title>ok' }),
  );

  await page.goto('/auth');
  const button = page.getByRole('button', { name: 'Sign in with UnAlbum' });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page).toHaveURL(/unalbum\.example\/oauth\/authorize/);
});
