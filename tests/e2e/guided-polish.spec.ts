import fs from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function clearEditorEntry(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
}

async function mockAnalysis(page: Page) {
  await page.route('**/api/ai/analyze', async (route) => {
    const body = route.request().postDataJSON() as { images?: Array<{ name?: string }> } | null;
    const images = body?.images ?? [];
    await route.fulfill({
      json: {
        profiles: images.map((image, index) => ({
          index,
          description: `A studied frame called ${image.name ?? index}.`,
          tags: ['scene:studio', 'colour:cool'],
        })),
      },
    });
  });
}

async function uploadPngs(
  page: Page,
  studio: Locator,
  files: Array<{ name: string; buffer: Buffer }>,
) {
  const input = studio.locator('input[type="file"]').first();
  await input.setInputFiles(files.map((file) => ({ ...file, mimeType: 'image/png' })));
}

async function canvasPng(page: Page, width: number, height: number, colour: string) {
  const base64 = await page.evaluate(
    ({ width: w, height: h, colour: fill }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Canvas is unavailable');
      }
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1];
    },
    { width, height, colour },
  );
  return Buffer.from(base64, 'base64');
}

test('the copy step clears samples, glows AI fields, styles pages, and survives a reload', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const buffer = fs.readFileSync('public/icon-192.png');
  await uploadPngs(page, studio, [
    { name: 'style-1.png', buffer },
    { name: 'style-2.png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });
  await studio.locator('.guided-template').first().click();
  await studio.getByRole('button', { name: 'Continue' }).click();
  await expect(studio.getByRole('heading', { name: 'Copy & style' })).toBeVisible();

  // Sample text can be wiped in one go; status stays "Not written" and the
  // clear button disappears once there is nothing left to clear.
  const firstCard = studio.locator('.guided-text-card').first();
  await expect(firstCard.locator('.guided-field__control').first()).not.toHaveValue('');
  await studio.getByRole('button', { name: 'Clear sample copy' }).click();
  await expect(studio.getByRole('button', { name: 'Clear sample copy' })).toHaveCount(0);
  const inputs = firstCard.locator('.guided-field__control');
  for (let index = 0; index < (await inputs.count()); index += 1) {
    await expect(inputs.nth(index)).toHaveValue('');
  }
  await expect(firstCard.locator('.guided-copy-status')).toHaveText('Not written');

  let copyRequests = 0;
  await page.route('**/api/ai/copy', async (route) => {
    copyRequests += 1;
    await route.fulfill({
      json: {
        pages: [
          {
            kicker: 'Model kicker',
            title: 'AI title',
            deck: 'AI deck',
            body: 'AI body',
            caption: 'AI caption',
          },
        ],
      },
    });
  });
  const writeButton = studio.getByRole('button', { name: 'Write with AI' });
  await expect(writeButton).toHaveClass(/button--ai/);
  await writeButton.click();
  await expect(firstCard.getByLabel('Title')).toHaveValue('AI title');
  await expect(firstCard.locator('.guided-field.is-ai-filled').first()).toBeVisible();
  await expect(firstCard.locator('.guided-copy-status')).toHaveText('AI draft');
  expect(copyRequests).toBe(1);

  // Editing an AI field removes its glow and marks the page edited, without
  // adding a left border to the card.
  await firstCard.getByLabel('Deck').fill('My own deck');
  await expect(firstCard.locator('.guided-copy-status')).toHaveText('Edited');
  await expect(firstCard.locator('.guided-field').filter({ hasText: 'Deck' })).not.toHaveClass(/is-ai-filled/);
  expect(await firstCard.evaluate((node) => getComputedStyle(node).boxShadow)).toBe('none');

  // Per-page background colour uses the same paper swatches as the editor.
  await firstCard.getByRole('button', { name: 'Background color' }).click();
  const popover = studio.locator('.guided-color-popover');
  await expect(popover).toBeVisible();
  await popover.locator('.theme-card__swatch--pale-blue').click();
  await expect(firstCard).toHaveClass(/magazine-page--theme-pale-blue/);
  await expect(popover).toHaveCount(0);

  // Corner radius sits at the bottom of the style step and changes the value.
  const range = studio.locator('.guided-radius-control input[type="range"]');
  const beforeRadius = Number(await range.inputValue());
  await range.focus();
  await page.keyboard.press('ArrowRight');
  await expect(studio.locator('.guided-radius-control output')).toHaveText(`${beforeRadius + 1}px`);

  // Reload restores the studio, its text, and the chosen style.
  await page.reload();
  const restored = page.locator('.guided-screen');
  await expect(restored.getByRole('heading', { name: 'Copy & style' })).toBeVisible({ timeout: 20_000 });
  await expect(restored.getByText('Restored your saved draft.')).toBeVisible();
  const restoredCard = restored.locator('.guided-text-card').first();
  await expect(restoredCard.getByLabel('Title')).toHaveValue('AI title');
  await expect(restoredCard.getByLabel('Deck')).toHaveValue('My own deck');
  await expect(restoredCard).toHaveClass(/magazine-page--theme-pale-blue/);
});

test('edits made while AI writes win, and Regenerate copy applies the unused AI wording', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const buffer = fs.readFileSync('public/icon-192.png');
  await uploadPngs(page, studio, [
    { name: 'race-1.png', buffer },
    { name: 'race-2.png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });
  await studio.locator('.guided-template').first().click();
  await studio.getByRole('button', { name: 'Continue' }).click();

  let copyRequests = 0;
  let releaseCopy: (() => void) | null = null;
  await page.route('**/api/ai/copy', async (route) => {
    copyRequests += 1;
    await new Promise<void>((resolve) => {
      releaseCopy = resolve;
    });
    await route.fulfill({
      json: {
        pages: [
          {
            kicker: 'Model kicker',
            title: 'Model title',
            deck: 'Model deck',
            body: 'Model body',
            caption: 'Model caption',
          },
        ],
      },
    });
  });

  await studio.getByRole('button', { name: 'Write with AI' }).click();
  await expect.poll(() => copyRequests).toBe(1);
  await expect.poll(() => Boolean(releaseCopy)).toBe(true);

  const card = studio.locator('.guided-text-card').first();
  await card.getByLabel('Title').fill('My own title');
  await expect(card.locator('.guided-copy-status')).toHaveText('Edited');

  // The model finishes while the user's own title is already there.
  releaseCopy!();
  await expect(card.getByLabel('Deck')).toHaveValue('Model deck');
  await expect(card.getByLabel('Title')).toHaveValue('My own title');
  await expect(card.locator('.guided-field').filter({ hasText: 'Deck' })).toHaveClass(/is-ai-filled/);
  await expect(card.locator('.guided-field').filter({ hasText: 'Title' })).not.toHaveClass(/is-ai-filled/);

  // "Regenerate copy" reuses the previously generated but unused AI wording
  // instead of paying for another write.
  await card.getByRole('button', { name: 'Regenerate copy' }).click();
  await expect(card.getByLabel('Title')).toHaveValue('Model title');
  expect(copyRequests).toBe(1);
});

test('auto arrange picks layouts from photo orientation instead of one maximum-capacity page', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  // Isolate this draft from photos other specs left in the shared account library.
  await page.route('**/api/account/uploads**', (route) => route.fulfill({ json: { uploads: [] } }));
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const landscape = await Promise.all([
    canvasPng(page, 640, 320, '#587b9a'),
    canvasPng(page, 640, 320, '#6f8fa8'),
    canvasPng(page, 640, 320, '#8a6f5c'),
    canvasPng(page, 640, 320, '#a58b6f'),
  ]);
  await uploadPngs(
    page,
    studio,
    landscape.map((buffer, index) => ({ name: `wide-${index}.png`, buffer })),
  );
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(4, { timeout: 60_000 });
  await studio.getByRole('button', { name: 'Arrange the rest' }).click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(2, { timeout: 20_000 });
  await expect(studio.locator('.guided-result-card .layout-thumb--panorama')).toHaveCount(2);
  await expect(studio.locator('.guided-result-card .guided-result-photo')).toHaveCount(4);
});

test('a selected UnAlbum photo counts towards matching while it copies', async ({ page }) => {
  await clearEditorEntry(page);
  const image = fs.readFileSync('public/icon-192.png');
  const account = {
    id: '42',
    username: 'lumen',
    displayName: 'Lumen Studio',
    avatarUrl: '',
    boundAt: '2026-11-20T08:00:00.000Z',
  };
  const photo = {
    id: 'ua-0',
    filename: 'ua-0.jpg',
    name: '山间-0',
    width: 1600,
    height: 1067,
    bytes: 240000,
    createdAt: '2026-11-19T10:00:00.000Z',
    analysis: {
      status: 'ready',
      description: '晨雾中的山谷，远处有一排松树。',
      tags: ['山谷', '晨雾', '松树'],
      source: 'unalbum',
      analyzedAt: '2026-11-19T10:05:00.000Z',
    },
    variants: {
      original: { url: '/icon-192.png', width: 1600, height: 1067, mimeType: 'image/png' },
      preview: { url: '/icon-192.png' },
      thumb: { url: '/icon-192.png' },
    },
  };
  await page.route('**/api/unalbum/status', (route) =>
    route.fulfill({ json: { configured: true, bound: true, account } }),
  );
  await page.route('**/api/unalbum/photos**', (route) =>
    route.fulfill({ json: { photos: [photo], nextCursor: null, account } }),
  );
  await page.route('**/api/unalbum/thumb/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: image }),
  );
  let releaseImport: (() => void) | null = null;
  await page.route('**/api/unalbum/import', async (route) => {
    await new Promise<void>((resolve) => {
      releaseImport = resolve;
    });
    await route.fulfill({
      json: {
        assets: [
          {
            id: 'upload-ua-0',
            name: '山间-0',
            src: '/icon-192.png',
            note: '',
            width: 1600,
            height: 1067,
            bytes: 240000,
            unalbumId: 'ua-0',
            analysis: { description: '晨雾中的山谷，远处有一排松树。', tags: ['山谷', '晨雾', '松树'], source: 'unalbum' },
          },
        ],
      },
    });
  });
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const remote = studio.locator('.guided-photo-cell').filter({ hasText: '山间-0' }).locator('.ai-library-item');
  await expect(remote).toBeVisible({ timeout: 15_000 });
  await remote.click();
  await expect.poll(() => Boolean(releaseImport)).toBe(true);

  // A selected photo still copying occupies the selected count and must drive
  // the layout recommendations.
  await expect(studio.locator('.guided-toolbar .panel-tag')).toContainText('1 selected');
  await expect(studio.locator('.guided-template').first()).toBeVisible();
  await expect(studio.locator('.ai-library-item__importing')).toBeVisible();

  // Picking a layout while the copy is in flight waits for the photo and
  // finishes the page as soon as it lands.
  await studio.locator('.guided-template').first().click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(0);
  releaseImport!();
  await expect(studio.locator('.guided-result-card')).toHaveCount(1, { timeout: 15_000 });
  await expect(studio.locator('.guided-toolbar .panel-tag')).toContainText('0 selected');
});

test('Load more UnAlbum photos sits in the import row and is not full width', async ({ page }) => {
  await clearEditorEntry(page);
  const account = {
    id: '42',
    username: 'lumen',
    displayName: 'Lumen Studio',
    avatarUrl: '',
    boundAt: '2026-11-20T08:00:00.000Z',
  };
  await page.route('**/api/unalbum/status', (route) =>
    route.fulfill({ json: { configured: true, bound: true, account } }),
  );
  await page.route('**/api/unalbum/photos**', (route) =>
    route.fulfill({ json: { photos: [], nextCursor: 'next-page', account } }),
  );
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const importRow = studio.locator('.guided-import');
  const upload = importRow.locator('.guided-import__button').first();
  const more = importRow.getByRole('button', { name: 'Load more UnAlbum photos' });
  await expect(more).toBeVisible({ timeout: 15_000 });
  await expect(upload).toBeVisible();
  const rowBox = await importRow.boundingBox();
  const moreBox = await more.boundingBox();
  const uploadBox = await upload.boundingBox();
  expect(rowBox && moreBox && uploadBox).toBeTruthy();
  if (!rowBox || !moreBox || !uploadBox) {
    return;
  }
  expect(moreBox.width).toBeLessThan(rowBox.width * 0.8);
  expect(Math.abs(moreBox.y - uploadBox.y)).toBeLessThan(3);
});

test('copy-step changes survive a return to photos and a layout swap can change photo capacity', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const buffer = fs.readFileSync('public/icon-192.png');
  await uploadPngs(page, studio, [
    { name: 'back-1.png', buffer },
    { name: 'back-2.png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });
  await studio.locator('.guided-template').first().click();
  await studio.getByRole('button', { name: 'Continue' }).click();
  const card = studio.locator('.guided-text-card').first();
  await expect(card).toHaveClass(/magazine-page--theme-warm-beige/);

  // Change the copy, theme and page layout in the copy step.
  await card.getByLabel('Title').fill('Coastline');
  await card.getByRole('button', { name: 'Background color' }).click();
  await studio.locator('.guided-color-popover .theme-card__swatch--pale-blue').click();
  await expect(card).toHaveClass(/magazine-page--theme-pale-blue/);
  await card.getByRole('button', { name: 'Swap template' }).click();
  const picker = card.locator('.guided-inline-picker__templates');
  await expect(picker.locator('.guided-inline-template--other').first()).toBeVisible();
  await picker.getByRole('button', { name: 'Cover', exact: true }).click();
  await expect(card.locator('.guided-text-card__photos .guided-result-photo')).toHaveCount(1);

  // Returning to the photos step shows the new layout and the dropped photo
  // is free to reuse again (it is folded into the used tray only if placed).
  await studio.getByRole('tab', { name: /Photos & layout/ }).click();
  const resultCard = studio.locator('.guided-result-card').first();
  await expect(resultCard.locator('.layout-thumb--cover')).toHaveCount(1);
  await expect(resultCard.locator('.guided-result-photo')).toHaveCount(1);
  await expect(studio.locator('.guided-toolbar .panel-tag')).toContainText('0 selected');

  // Coming forward again keeps the text and the chosen background.
  await studio.getByRole('tab', { name: /Copy & style/ }).click();
  const restored = studio.locator('.guided-text-card').first();
  await expect(restored.getByLabel('Title')).toHaveValue('Coastline');
  await expect(restored).toHaveClass(/magazine-page--theme-pale-blue/);
  await expect(restored.locator('.layout-thumb--cover')).toHaveCount(1);
});

test('auto arrange gives six portraits an editorial rhythm instead of a hexa grid', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  await page.route('**/api/account/uploads**', (route) => route.fulfill({ json: { uploads: [] } }));
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const buffers = await Promise.all(
    Array.from({ length: 6 }, (_, index) => canvasPng(page, 320, 480, `hsl(${index * 40}, 40%, 50%)`)),
  );
  await uploadPngs(
    page,
    studio,
    buffers.map((buffer, index) => ({ name: `portrait-${index}.png`, buffer })),
  );
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(6, { timeout: 60_000 });
  await studio.getByRole('button', { name: 'Arrange the rest' }).click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(3, { timeout: 20_000 });
  await expect(studio.locator('.guided-result-card .layout-thumb--hexa')).toHaveCount(0);
  await expect(studio.locator('.guided-result-card .layout-thumb--quintet')).toHaveCount(0);
  const templates = await studio
    .locator('.guided-result-card .layout-thumb')
    .evaluateAll((nodes) => nodes.map((node) => node.className));
  expect(templates.join(' ')).toContain('layout-thumb--cover');
  expect(templates.join(' ')).toContain('layout-thumb--diptych');
  expect(templates.join(' ')).toContain('layout-thumb--triptych');
  await expect(studio.locator('.guided-result-card .guided-result-photo')).toHaveCount(6);
});

test('auto arrange groups photos by AI scene tags', async ({ page }) => {
  await clearEditorEntry(page);
  await page.route('**/api/account/uploads**', (route) => route.fulfill({ json: { uploads: [] } }));
  let analyzeCalls = 0;
  await page.route('**/api/ai/analyze', async (route) => {
    analyzeCalls += 1;
    const body = route.request().postDataJSON() as { images?: Array<{ name?: string }> } | null;
    const images = body?.images ?? [];
    await route.fulfill({
      json: {
        profiles: images.map((image, index) => {
          const name = image.name ?? '';
          const mountain = name.startsWith('mountain');
          return {
            index,
            description: mountain ? 'Mist over a mountain valley.' : 'A busy city street at night.',
            tags: mountain ? ['scene:mountain', 'colour:cool'] : ['scene:city', 'colour:warm'],
          };
        }),
      },
    });
  });
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const buffers = await Promise.all(
    Array.from({ length: 6 }, (_, index) => canvasPng(page, 320, 480, `hsl(${index * 35}, 40%, 50%)`)),
  );
  const names = ['mountain-1', 'city-1', 'mountain-2', 'city-2', 'mountain-3', 'city-3'];
  await uploadPngs(
    page,
    studio,
    buffers.map((buffer, index) => ({ name: `${names[index]}.png`, buffer })),
  );
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(6, { timeout: 60_000 });
  await expect.poll(() => analyzeCalls, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(900);
  await studio.getByRole('button', { name: 'Arrange the rest' }).click();
  await expect(studio.locator('.guided-result-card').first()).toBeVisible({ timeout: 20_000 });
  const groups = await studio.locator('.guided-result-card').evaluateAll((cards) =>
    cards.map((card) =>
      Array.from(card.querySelectorAll('.guided-result-photo')).map(
        (photo) => (photo.getAttribute('title') ?? '').startsWith('mountain') ? 'mountain' : 'city',
      ),
    ),
  );
  expect(groups.flat().length).toBe(6);
  for (const group of groups) {
    expect(new Set(group).size, `mixed group ${group.join(',')}`).toBe(1);
  }
});


test('guided studio undo and redo cover pages and copy edits', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const undo = studio.getByRole('button', { name: 'Undo' });
  const redo = studio.getByRole('button', { name: 'Redo' });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();

  const buffer = fs.readFileSync('public/icon-192.png');
  await uploadPngs(page, studio, [
    { name: 'undo-1.png', buffer },
    { name: 'undo-2.png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });
  await studio.locator('.guided-template').first().click();
  const cards = studio.locator('.guided-result-card');
  await expect(cards).toHaveCount(1);
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(cards).toHaveCount(0);
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect(cards).toHaveCount(1);

  // Keyboard shortcuts work outside text fields.
  await studio.getByRole('heading', { name: 'Build a folio from your photos' }).click();
  await page.keyboard.press('Control+z');
  await expect(cards).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(cards).toHaveCount(1);

  await studio.getByRole('button', { name: 'Continue' }).click();
  const card = studio.locator('.guided-text-card').first();
  await card.getByLabel('Title').fill('Undo me');
  await expect(card.getByLabel('Title')).toHaveValue('Undo me');
  await undo.click();
  await expect(card.getByLabel('Title')).not.toHaveValue('Undo me');
  await redo.click();
  await expect(card.getByLabel('Title')).toHaveValue('Undo me');
});

test('guided studio preview renders the real pages, and failed uploads can be retried', async ({ page }) => {
  await clearEditorEntry(page);
  await mockAnalysis(page);
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');

  let allowUploads = false;
  await page.route('**/api/uploads', async (route) => {
    if (!allowUploads) {
      await route.fulfill({ status: 500, json: { error: 'Storage is busy. Try again in a moment.' } });
      return;
    }
    await route.continue();
  });
  const buffer = fs.readFileSync('public/icon-192.png');
  await uploadPngs(page, studio, [{ name: 'guided-retry.png', buffer }]);
  const retry = studio.locator('.guided-upload-retry');
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await expect(retry).toContainText('1 photo did not upload.');
  allowUploads = true;
  await retry.getByRole('button', { name: 'Retry' }).click();
  await expect(studio.locator('.guided-upload-retry')).toHaveCount(0, { timeout: 30_000 });
  await expect(studio.locator('.guided-photo-cell').filter({ hasText: 'guided-retry' })).toBeVisible({
    timeout: 30_000,
  });

  await studio.locator('.guided-template').first().click();
  await studio.getByRole('button', { name: 'Preview' }).click();
  const dialog = page.getByRole('dialog', { name: 'Preview your folio' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.guided-preview-card')).toHaveCount(1);
  await expect(dialog.locator('.guided-preview-card .magazine-page')).toHaveCount(1);
  await expect(dialog.locator('.guided-preview-card .magazine-page img')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});


test('Start from a template opens the template picker from the guided studio', async ({ page }) => {
  await clearEditorEntry(page);
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  await expect(studio).toBeVisible({ timeout: 20_000 });
  await studio.getByRole('button', { name: 'Start from a template' }).click();
  const dialog = page.locator('.layout-picker-dialog--packs');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Built-in folio starters' })).toBeVisible();
  await expect(dialog.locator('.template-pack-card').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});
