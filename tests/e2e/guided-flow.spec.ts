import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { openLayoutPicker, signIn } from './helpers';

// The photo-first entry is only used by these specs; the rest of the suite
// starts with the "template-first" preference from the storage state.
test('a new draft opens on the photo wall and builds pages from photos', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor');

  const studio = page.locator('.guided-screen');
  await expect(studio).toBeVisible();
  await expect(studio.getByRole('heading', { name: 'Build a folio from your photos' })).toBeVisible();
  // Photos and layout are one step; only text remains as the second step.
  await expect(studio.getByRole('tab')).toHaveCount(2);
  await expect(studio.getByRole('tab', { name: /Photos & layout/ })).toBeVisible();
  await expect(studio.getByRole('tab', { name: /Copy/ })).toBeVisible();

  // Upload two photos from inside the guided flow.
  const buffer = fs.readFileSync('public/icon-192.png');
  await studio.locator('input[type="file"]').setInputFiles([
    { name: 'guided-1.png', mimeType: 'image/png', buffer },
    { name: 'guided-2.png', mimeType: 'image/png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });

  // The cover is chosen from the selected photo itself; there is no cover step.
  const firstCell = studio.locator('.guided-photo-cell').filter({ hasText: 'guided-1' });
  await firstCell.locator('.guided-cover-toggle').click();
  await expect(firstCell.locator('.guided-cover-toggle')).toHaveAttribute('aria-pressed', 'true');
  // Marking the cover places that photo, so only the second photo is staged.
  await expect(studio.locator('.guided-pool .ai-library-item.is-selected')).toHaveCount(1);
  await expect(firstCell.locator('.ai-library-item')).toHaveClass(/is-used/);

  // Photos and layout share one screen: choosing photos immediately offers
  // the matching layouts and the arranged pages beside them.
  await expect(studio.getByRole('heading', { name: 'Arranged pages' })).toBeVisible();
  await expect(studio.locator('.guided-template').first()).toBeVisible();
  const templateCount = await studio.locator('.guided-template').count();
  expect(templateCount).toBeGreaterThan(0);
  await studio.locator('.guided-template').first().click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(2);
  await expect(studio.locator('.guided-result-card.is-cover')).toHaveCount(1);

  // A placed photo is still selectable for reuse: the page stays, the used
  // mask stays, and the recommendation returns.
  await expect(studio.locator('.guided-pool .ai-library-item.is-selected')).toHaveCount(0);
  const usedCell = studio.locator('.guided-photo-cell').filter({ hasText: 'guided-2' });
  await expect(usedCell.locator('.ai-library-item')).toHaveClass(/is-used/);
  await usedCell.locator('.ai-library-item').click();
  await expect(usedCell.locator('.ai-library-item')).toHaveClass(/is-selected/);
  await expect(studio.locator('.guided-result-card')).toHaveCount(2);
  await expect(studio.locator('.guided-template').first()).toBeVisible();
  await usedCell.locator('.ai-library-item').click();
  await expect(studio.locator('.guided-pool .ai-library-item.is-selected')).toHaveCount(0);

  // Each arranged card carries its own chapter name.
  const sectionInput = studio.locator('.guided-result-card .guided-result-card__section input').first();
  await sectionInput.fill('Coastline');
  await expect(sectionInput).toHaveValue('Coastline');

  // Each card can swap its template and its photos in place.
  const pageCard = studio.locator('.guided-result-card').nth(1);
  await pageCard.getByRole('button', { name: 'Swap template' }).click();
  await pageCard.locator('.guided-inline-picker__templates').getByRole('button', { name: 'Plate', exact: true }).click();
  await expect(pageCard).toContainText('Plate');
  await pageCard.getByRole('button', { name: 'Swap photos' }).click();
  const photoDialog = page.locator('.guided-photo-dialog');
  await expect(photoDialog).toBeVisible();
  const unselectedTile = photoDialog.locator('.guided-photo-tile:not(.is-selected)').first();
  if (await unselectedTile.count()) {
    await unselectedTile.click();
  }
  const applyPhotos = photoDialog.getByRole('button', { name: 'Apply', exact: true });
  await expect(applyPhotos).toBeEnabled();
  await applyPhotos.click();
  await expect(photoDialog).toHaveCount(0);

  await studio.getByRole('button', { name: 'Continue' }).click();

  // One text card per page; AI copy fills the fields from the photo context.
  type CopyRequest = {
    brief?: string;
    pages: Array<{
      label?: string;
      template?: string;
      frames?: Array<{ slot?: string; w?: number; h?: number; share?: number }>;
      photos: Array<{ description?: string; tags?: string[]; dataUrl?: string; slot?: string }>;
    }>;
  };
  let copyRequest: CopyRequest | null = null;
  await page.route('**/api/ai/copy', async (route) => {
    copyRequest = route.request().postDataJSON() as CopyRequest;
    const body = copyRequest;
    await route.fulfill({
      json: { pages: body.pages.map((_page, index) => ({ title: `AI title ${index + 1}`, deck: 'AI deck' })) },
    });
  });
  await expect(studio.getByRole('heading', { name: 'Write the copy' })).toBeVisible();
  const cards = await studio.locator('.guided-text-card').count();
  expect(cards).toBe(2);
  // The chapter name reached the page that owns it.
  await expect(studio.locator('.guided-text-card').filter({ hasText: 'Coastline' })).toHaveCount(1);

  await studio.getByRole('button', { name: 'Write with AI' }).click();
  const firstCopyCard = studio.locator('.guided-text-card').first();
  await expect(firstCopyCard.getByLabel('Title')).toHaveValue('AI title 1');

  // Editing a field flips the card's status, and the swap controls press in
  // while their picker is open.
  await firstCopyCard.getByLabel('Deck').fill('Harbour light');
  await expect(firstCopyCard.locator('.guided-copy-status')).toHaveText('Edited');
  const swapTemplate = firstCopyCard.getByRole('button', { name: 'Swap template' });
  await swapTemplate.click();
  await expect(swapTemplate).toHaveAttribute('aria-pressed', 'true');
  await expect(firstCopyCard.locator('.guided-inline-picker__templates')).toBeVisible();
  await swapTemplate.click();
  await expect(firstCopyCard.locator('.guided-inline-picker__templates')).toHaveCount(0);

  // The model must never receive placeholder copy or metadata about the layout:
  // that is what made it write "先排三张，再谈它们是什么".
  expect(copyRequest).not.toBeNull();
  const request = copyRequest as unknown as CopyRequest;
  expect(request.brief ?? '').not.toContain('Upload photographs');
  expect(request.pages.every((page) => (page.label ?? '') === '')).toBeTruthy();
  const grounded = request.pages.every((page) =>
    page.photos.every(
      (photo) =>
        (photo.description ?? '').trim().length > 0 ||
        (photo.tags ?? []).length > 0 ||
        (photo.dataUrl ?? '').startsWith('data:image/'),
    ),
  );
  expect(grounded).toBeTruthy();

  // Every page tells the model how it is built: the template id, the real
  // image boxes in millimetres, and which frame each photo sits in.
  expect(request.pages.every((page) => Boolean(page.template))).toBeTruthy();
  expect(
    request.pages.every(
      (page) =>
        (page.frames ?? []).length > 0 &&
        (page.frames ?? []).every((frame) => (frame.w ?? 0) > 0 && (frame.h ?? 0) > 0),
    ),
  ).toBeTruthy();
  expect(request.pages.every((page) => page.photos.every((photo) => Boolean(photo.slot)))).toBeTruthy();

  // Copy survives a round trip to the photos step: only pages whose layout
  // changed are rebuilt, so finished copy and its status are never thrown away.
  const footer = studio.locator('.guided-screen__footer');
  await footer.getByRole('button', { name: 'Back' }).click();
  await expect(studio.getByRole('tab', { name: /Photos & layout/ })).toBeVisible();
  await footer.getByRole('button', { name: 'Continue' }).click();
  await expect(firstCopyCard.getByLabel('Title')).toHaveValue('AI title 1');
  await expect(firstCopyCard.getByLabel('Deck')).toHaveValue('Harbour light');
  await expect(firstCopyCard.locator('.guided-copy-status')).toHaveText('Edited');

  await footer.getByRole('button', { name: 'Finish and edit' }).click();
  await expect(studio).toHaveCount(0);
  await expect(page.locator('.page-chip')).toHaveCount(2);
  await expect(page.locator('.page-chip').first()).toContainText('AI title 1');

  // The edited folio can go back to the guided pages without losing the plan.
  await page.getByRole('button', { name: /Start from photos|Guided studio/ }).click();
  await expect(page.locator('.guided-screen')).toBeVisible();
  await page.locator('.guided-screen').getByRole('tab', { name: /Photos & layout/ }).click();
  await expect(page.locator('.guided-result-card')).toHaveCount(2);
});

test('the guided URL import accepts a batch of lines', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor');
  const studio = page.locator('.guided-screen');
  await expect(studio).toBeVisible();

  const imported: string[] = [];
  await page.route('**/api/uploads/from-url', async (route) => {
    const payload = route.request().postDataJSON() as { url: string };
    imported.push(payload.url);
    const index = imported.length;
    const src = `/uploads/guided-url-${index}.jpg`;
    await route.fulfill({
      json: {
        assets: [
          {
            id: `guided-url-${index}`,
            name: `guided-url-${index}.jpg`,
            src,
            note: '',
            width: 1200,
            height: 800,
            mimeType: 'image/jpeg',
            variants: { original: { src, width: 1200, height: 800 }, preview: null, thumb: null },
            delivery: { state: 'remote' },
          },
        ],
      },
    });
  });

  await studio.getByRole('button', { name: 'Import from URL' }).click();
  await studio.locator('.guided-url-row textarea').fill('https://example.com/one.jpg\nhttps://example.com/two.jpg');
  await studio.getByRole('button', { name: 'Import URL' }).click();

  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 20_000 });
  expect(imported).toEqual(['https://example.com/one.jpg', 'https://example.com/two.jpg']);
});

test('a large photo selection stays responsive and auto-arranges', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor');
  const studio = page.locator('.guided-screen');
  await expect(studio).toBeVisible();

  // 24 photos used to explode the combination search and freeze the tab.
  const buffer = fs.readFileSync('public/icon-192.png');
  await studio.locator('input[type="file"]').setInputFiles(
    Array.from({ length: 24 }, (_, index) => ({ name: `bulk-${index}.png`, mimeType: 'image/png', buffer })),
  );
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(24, { timeout: 60_000 });

  // The merged screen already shows the arranged-pages column and reacts to
  // a full selection without a step change.
  await expect(studio.getByRole('heading', { name: 'Arranged pages' })).toBeVisible();

  // Ctrl+A selects all photos in the window; the layout panel must answer fast.
  await studio.locator('.guided-pool .ai-library-item').first().focus();
  await page.keyboard.press('Control+a');
  await expect(studio.locator('.guided-template').first()).toBeVisible({ timeout: 5_000 });

  await studio.getByRole('button', { name: 'Arrange the rest' }).click();
  await expect(studio.locator('.guided-result-card').first()).toBeVisible({ timeout: 10_000 });
  await expect(studio.getByRole('button', { name: 'Continue' })).toBeEnabled();
});

test('the layout picker filters by photo count', async ({ page }) => {
  await signIn(page, '/editor');
  const picker = await openLayoutPicker(page);
  const filter = picker.getByRole('group', { name: 'Filter layouts by photo count' });
  await expect(filter).toBeVisible();

  await filter.getByRole('button', { name: '2 photos' }).click();
  const names = picker.locator('.layout-card__name');
  await expect(names.filter({ hasText: /^Diptych$/ })).toHaveCount(1);
  await expect(names.filter({ hasText: /^Grid$/ })).toHaveCount(0);

  await filter.getByRole('button', { name: 'All layouts' }).click();
  await expect(names.filter({ hasText: /^Grid$/ })).toHaveCount(1);
  await expect(names.filter({ hasText: /^Quintet$/ })).toHaveCount(1);
  await expect(names.filter({ hasText: /^Hexa$/ })).toHaveCount(1);
});

test('the guided studio keeps the photo library and its step labels on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor/new');

  const studio = page.locator('.guided-screen');
  await expect(studio.getByRole('tab', { name: /Photos & layout/ })).toBeVisible();
  await expect(studio.getByRole('tab', { name: /Copy/ })).toBeVisible();

  // The library used to collapse to zero height on one column, which pushed the
  // recommendations over the arranged pages and left nothing to pick photos in.
  const pool = studio.locator('.guided-pool');
  await expect(pool).toBeVisible();
  const poolBox = await pool.boundingBox();
  expect(poolBox?.height ?? 0).toBeGreaterThan(200);

  const recommendBox = await studio.locator('.guided-recommend').boundingBox();
  expect(recommendBox?.y ?? 0).toBeGreaterThanOrEqual((poolBox?.y ?? 0) + (poolBox?.height ?? 0) - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
