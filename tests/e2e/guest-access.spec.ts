import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a signed-in homepage no longer shows a Sign in button', async ({ page }) => {
  await signIn(page, '/');
  await page.waitForURL((url) => url.pathname === '/');
  await expect(page.locator('.site-page-header').getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('.site-page-header__identity')).toHaveText('e2euser');
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toHaveCount(0);
});

test('a guest homepage offers Sign in', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Sign in', exact: true }).first()).toBeVisible();
});

test('a guest editor reminds the visitor to sign in and AI layout asks for an account', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('finalfolio-editor-entry', 'classic');
    } catch {
      // ignore
    }
  });
  await page.goto('/editor/new');
  const banner = page.locator('.editor-guest-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Sign in');
  await expect(banner.getByRole('link', { name: 'Sign in' })).toBeVisible();

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  await expect(page).toHaveURL(/\/auth\?next=/);
});

test('a guest guided studio shows the reminder and keeps AI copy behind sign in', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  let analyzeCalls = 0;
  await page.route('**/api/ai/analyze', (route) => {
    analyzeCalls += 1;
    return route.fulfill({ status: 401, json: { error: 'Sign in required' } });
  });
  await page.route('**/api/uploads/from-url', (route) =>
    route.fulfill({
      json: {
        assets: [
          {
            id: 'guest-url-1',
            name: 'guest-url.jpg',
            src: '/icon-192.png',
            note: '',
            width: 1200,
            height: 800,
            mimeType: 'image/jpeg',
            variants: { original: { src: '/icon-192.png', width: 1200, height: 800 }, preview: null, thumb: null },
            delivery: { state: 'remote' },
          },
        ],
      },
    }),
  );

  await page.goto('/editor/new');
  const studio = page.locator('.guided-screen');
  await expect(studio).toBeVisible({ timeout: 20_000 });
  await expect(studio.locator('.guided-guest-banner')).toBeVisible();
  await expect(studio.locator('.guided-guest-banner')).toContainText('Sign in');

  await studio.getByRole('button', { name: 'Import from URL' }).click();
  await studio.locator('.guided-url-row textarea').fill('https://example.com/guest.jpg');
  await studio.getByRole('button', { name: 'Import URL' }).click();
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(1, { timeout: 20_000 });
  expect(analyzeCalls).toBe(0);

  await studio.locator('.guided-template').first().click();
  await studio.getByRole('button', { name: 'Continue' }).click();
  await expect(studio.getByRole('heading', { name: 'Copy & style' })).toBeVisible();
  await expect(studio.getByRole('button', { name: 'Write with AI' })).toHaveCount(0);
  await studio.getByRole('button', { name: 'Sign in to use AI' }).click();
  await expect(page).toHaveURL(/\/auth\?next=/);
});


test('a guest clicking Save folio is prompted to sign in', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('finalfolio-editor-entry', 'classic');
    } catch {
      // ignore
    }
  });
  await page.goto('/editor/new');
  await expect(page.locator('.editor-guest-banner')).toBeVisible();
  await page.getByRole('button', { name: 'Save folio' }).click();
  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Sign in to save this folio?');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/auth\?next=/);
});


test('signing out clears local drafts and cached guest uploads', async ({ page }) => {
  await signIn(page, '/account');
  await page.evaluate(async () => {
    localStorage.setItem('finalfolio-project-draft-v2', JSON.stringify({ assets: [], pages: [] }));
    localStorage.setItem('finalfolio-guided-draft-v1:new', JSON.stringify({ version: 1 }));
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('finalfolio-draft-uploads-v1', 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('uploads')) {
          database.createObjectStore('uploads', { keyPath: 'assetId' });
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('uploads', 'readwrite');
        transaction.objectStore('uploads').put({
          assetId: 'guest-test-1',
          blob: new Blob(['test'], { type: 'image/jpeg' }),
          name: 'test.jpg',
          type: 'image/jpeg',
          width: 10,
          height: 10,
          bytes: 4,
          updatedAt: Date.now(),
        });
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  });

  const logoutResponse = page.waitForResponse(
    (response) => response.url().endsWith('/api/auth/logout') && response.request().method() === 'POST',
  );
  await page.locator('.site-page-header').getByRole('button', { name: 'Sign out' }).click();
  await logoutResponse;
  await expect(page.locator('.site-page-header').getByRole('button', { name: 'Sign out' })).toHaveCount(0);

  const leftovers = await page.evaluate(async () => {
    const localKeys = Object.keys(localStorage).filter(
      (key) => key === 'finalfolio-project-draft-v2' || key.startsWith('finalfolio-guided-draft-v1:'),
    );
    const idbKeys = await new Promise<string[]>((resolve, reject) => {
      const request = indexedDB.open('finalfolio-draft-uploads-v1', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('uploads')) {
          database.close();
          resolve([]);
          return;
        }
        const transaction = database.transaction('uploads', 'readonly');
        const keysRequest = transaction.objectStore('uploads').getAllKeys();
        keysRequest.onsuccess = () => {
          database.close();
          resolve(keysRequest.result.map(String));
        };
        keysRequest.onerror = () => reject(keysRequest.error);
      };
    });
    return { localKeys, idbKeys };
  });

  expect(leftovers.localKeys).toEqual([]);
  expect(leftovers.idbKeys).toEqual([]);
});
