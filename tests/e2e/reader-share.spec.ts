import fs from 'node:fs';
import path from 'node:path';
import { devices, expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const coverFixture = fs.readFileSync(path.resolve('public/icon-192.png'));

function pageData(index: number, hero: string | null = null) {
  return {
    id: `share-page-${index}`,
    template: 'cover',
    theme: 'warm-beige',
    kicker: '',
    title: `Page ${index}`,
    deck: '',
    body: '',
    caption: '',
    customTemplate: null,
    slots: { hero },
    crops: { hero: { x: 50, y: 50, scale: 1, fit: 'cover' } },
  };
}

async function createShare(
  page: Page,
  projectOverrides: Record<string, unknown> = {},
) {
  const created = await page.request.post('/api/projects', {
    data: {
      project: {
        title: 'Reader share folio',
        subtitle: '',
        issue: 'TURN',
        frameRadius: 12,
        fonts: { title: 'default', deck: 'default', caption: 'default', body: 'default' },
        assets: [],
        pages: Array.from({ length: 6 }, (_, index) => pageData(index + 1)),
        ...projectOverrides,
      },
    },
  });
  expect(created.ok()).toBe(true);
  const project = await created.json();
  const shared = await page.request.post(`/api/projects/${project.id}/share`, { data: {} });
  expect(shared.ok()).toBe(true);
  const record = await shared.json();
  return { projectId: project.id as string, sharePath: record.share.path as string };
}

test('public share pages expose per-folio social metadata and a JPEG cover', async ({ page }) => {
  await signIn(page, '/editor');
  const uploaded = await page.request.post('/api/uploads', {
    multipart: { files: { name: 'share-cover.png', mimeType: 'image/png', buffer: coverFixture } },
  });
  expect(uploaded.ok()).toBe(true);
  const uploadedAssets = (await uploaded.json()).assets as Array<{ id: string }>;
  const coverAsset = uploadedAssets[0];

  const { projectId, sharePath } = await createShare(page, {
    title: '海边的夏天',
    subtitle: 'A week by the sea',
    issue: 'SUMMER',
    assets: [coverAsset],
    pages: [pageData(1, coverAsset.id)],
  });

  const documentResponse = await page.request.get(sharePath);
  expect(documentResponse.ok()).toBe(true);
  const html = await documentResponse.text();
  expect(html).toContain('<title>海边的夏天 | FinalFolio</title>');
  expect(html).toContain('property="og:title" content="海边的夏天 | FinalFolio"');
  expect(html).toContain('property="og:description" content="A week by the sea · 1 page · Shared by e2euser"');
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).toContain('name="robots" content="noindex"');
  expect(html).toMatch(/property="og:image" content="https?:\/\/[^"]+\/project\/[^/]+\/cover\.jpg\?v=[^"]+"/);
  expect(html).toMatch(new RegExp(`rel="canonical" href="https?://[^"]+${sharePath}"`));
  expect((html.match(/property="og:title"/g) ?? []).length).toBe(1);
  expect((html.match(/name="description"/g) ?? []).length).toBe(1);

  const coverResponse = await page.request.get(`${sharePath}/cover.jpg`);
  expect(coverResponse.status()).toBe(200);
  expect(coverResponse.headers()['content-type']).toContain('image/jpeg');
  const coverBytes = await coverResponse.body();
  expect(coverBytes[0]).toBe(0xff);
  expect(coverBytes[1]).toBe(0xd8);

  const disabled = await page.request.delete(`/api/projects/${projectId}/share`);
  expect(disabled.ok()).toBe(true);
  const disabledResponse = await page.request.get(sharePath);
  expect(disabledResponse.status()).toBe(404);
  const disabledHtml = await disabledResponse.text();
  expect(disabledHtml).toContain('<title>Shared folio not available | FinalFolio</title>');
  expect(disabledHtml).toContain('name="robots" content="noindex"');
  expect(disabledHtml).not.toContain('海边的夏天');
  expect((await page.request.get(`${sharePath}/cover.jpg`)).status()).toBe(404);
});

test('the reader offers copy link, page jump and a way back for signed-in viewers', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page, '/editor');
  const { sharePath } = await createShare(page);
  await page.goto(sharePath);
  await expect(page.locator('.issue-viewer__turnjs--ready')).toBeVisible({ timeout: 20_000 });

  // Signed-in viewers used to be trapped in the reader with no navigation.
  await expect(page.getByRole('link', { name: 'Open editor' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to FinalFolio' })).toBeVisible();

  await page.getByRole('button', { name: 'Copy link' }).first().click();
  await expect(page.getByRole('button', { name: 'Copied' }).first()).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    await page.evaluate(() => `${window.location.origin}/project/${window.location.pathname.split('/').pop()}`),
  );

  const jump = page.getByRole('combobox', { name: 'Go to page' });
  await expect(jump).toHaveValue('1');
  await jump.selectOption('4');
  await expect.poll(async () => page.locator('.issue-view-tools__caption').innerText()).toContain('4');
});

test('a transient reader failure can be retried without leaving the page', async ({ page }) => {
  await signIn(page, '/editor');
  const { sharePath } = await createShare(page);
  let failOnce = true;
  await page.route('**/api/issues/*', async (route) => {
    if (failOnce) {
      failOnce = false;
      await route.fulfill({ status: 503, json: { error: 'Service temporarily unavailable.' } });
      return;
    }
    await route.continue();
  });

  await page.goto(sharePath);
  await expect(page.getByRole('heading', { name: 'Shared folio not available.' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.issue-viewer__turnjs--ready')).toBeVisible({ timeout: 20_000 });
});

test('unknown client routes return a real 404 while known surfaces stay 200', async ({ page }) => {
  expect((await page.request.get('/definitely-not-a-real-route')).status()).toBe(404);
  expect((await page.request.get('/editor')).status()).toBe(200);
  await page.goto('/definitely-not-a-real-route');
  await expect(page.getByRole('heading', { name: 'This page is not part of the folio.' })).toBeVisible();
});


test('fullscreen falls back to an in-page overlay when the browser lacks the API', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined, configurable: true });
      Object.defineProperty(Element.prototype, 'webkitRequestFullscreen', { value: undefined, configurable: true });
      Object.defineProperty(Element.prototype, 'mozRequestFullScreen', { value: undefined, configurable: true });
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor');
  const { sharePath } = await createShare(page);
  await page.goto(sharePath);
  await expect(page.locator('.issue-viewer__turnjs--ready')).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Fullscreen' }).click();
  const shell = page.locator('.issue-view-shell');
  await expect(shell).toHaveClass(/is-fullscreen/);
  await expect(page.getByRole('button', { name: 'Exit fullscreen' }).first()).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(shell).not.toHaveClass(/is-fullscreen/);
  await expect(page.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
});

test('the mobile reader offers a fullscreen button and uses the same fallback', async ({ browser }) => {
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  await page.addInitScript(() => {
    try {
      Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined, configurable: true });
      Object.defineProperty(Element.prototype, 'webkitRequestFullscreen', { value: undefined, configurable: true });
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor');
  const { sharePath } = await createShare(page);
  await page.goto(sharePath);
  await expect(page.locator('.issue-viewer__turnjs--ready')).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Fullscreen' }).click();
  await expect(page.locator('.issue-view-shell')).toHaveClass(/is-fullscreen/);
  await expect(page.getByRole('button', { name: 'Exit fullscreen' }).first()).toBeVisible();
  await context.close();
});
