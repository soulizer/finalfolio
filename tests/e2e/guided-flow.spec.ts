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

  // Photo analysis happens when the photo is selected, not when copy is
  // written: the copy request must be text-only.
  await page.route('**/api/ai/analyze', async (route) => {
    const body = route.request().postDataJSON() as { images: Array<{ name: string }> };
    await route.fulfill({
      json: {
        profiles: body.images.map((image, index) => ({
          index,
          description: `A quiet harbour seen in ${image.name}.`,
          tags: ['scene:harbour', 'colour:cool'],
        })),
      },
    });
  });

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

  // There is no separate cover: the first arranged page is the cover. A photo
  // has no "Set as cover" control, and no page is marked as a special cover.
  await expect(studio.locator('.guided-cover-toggle')).toHaveCount(0);
  await expect(studio.locator('.guided-cover-hint')).toHaveCount(0);

  // Photos and layout share one screen: choosing photos immediately offers
  // the matching layouts and the arranged pages beside them.
  await expect(studio.getByRole('heading', { name: 'Arranged pages' })).toBeVisible();
  await expect(studio.locator('.guided-template').first()).toBeVisible();
  const templateCount = await studio.locator('.guided-template').count();
  expect(templateCount).toBeGreaterThan(0);
  await studio.locator('.guided-template').first().click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(1);
  await expect(studio.locator('.guided-result-card').first().locator('.guided-result-card__index')).toHaveText('01');
  await expect(studio.locator('.guided-result-card.is-cover')).toHaveCount(0);

  // A placed photo is still selectable for reuse: used photos fold into a
  // tray that expands on demand, the page stays, and the recommendation returns.
  await expect(studio.locator('.guided-pool .ai-library-item.is-selected')).toHaveCount(0);
  await expect(studio.locator('.guided-used .ai-library-item')).toHaveCount(0);
  await studio.locator('.guided-used__toggle').click();
  const usedCell = studio.locator('.guided-used .guided-photo-cell').filter({ hasText: 'guided-2' });
  await expect(usedCell.locator('.ai-library-item')).toHaveClass(/is-used/);
  await usedCell.locator('.ai-library-item').click();
  await expect(usedCell.locator('.ai-library-item')).toHaveClass(/is-selected/);
  await expect(studio.locator('.guided-result-card')).toHaveCount(1);
  await expect(studio.locator('.guided-template').first()).toBeVisible();
  await usedCell.locator('.ai-library-item').click();
  await expect(usedCell.locator('.ai-library-item')).not.toHaveClass(/is-selected/);

  // Each arranged card carries its own chapter name.
  const sectionInput = studio.locator('.guided-result-card .guided-result-card__section input').first();
  await sectionInput.fill('Coastline');
  await expect(sectionInput).toHaveValue('Coastline');

  // Each card can swap its template and its photos in place.
  const pageCard = studio.locator('.guided-result-card').first();
  await pageCard.getByRole('button', { name: 'Swap template' }).click();
  await pageCard.locator('.guided-inline-picker__templates').getByRole('button', { name: 'Contrast', exact: true }).click();
  await expect(pageCard).toContainText('Contrast');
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
  await expect(studio.getByRole('heading', { name: 'Copy & style' })).toBeVisible();
  const cards = await studio.locator('.guided-text-card').count();
  expect(cards).toBe(1);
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
  // Every photo carries the description written at selection time, and no
  // pixels are sent with the copy request at all.
  expect(
    request.pages.every((page) => page.photos.every((photo) => (photo.description ?? '').length > 0)),
  ).toBeTruthy();
  expect(request.pages.every((page) => page.photos.every((photo) => !photo.dataUrl))).toBeTruthy();
  expect(request.pages[0]?.photos[0]?.description ?? '').toContain('quiet harbour');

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
  await expect(page.locator('.page-chip')).toHaveCount(1);
  await expect(page.locator('.page-chip').first()).toContainText('AI title 1');

  // The edited folio can go back to the guided pages without losing the plan.
  await page.getByRole('button', { name: /Start from photos|Guided studio/ }).click();
  await expect(page.locator('.guided-screen')).toBeVisible();
  await page.locator('.guided-screen').getByRole('tab', { name: /Photos & layout/ }).click();
  await expect(page.locator('.guided-result-card')).toHaveCount(1);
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

test('the photo step leads with a visible upload row and has no cover step', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');

  // Adding photos is a named control row, not micro buttons in the heading.
  const importRow = studio.locator('.guided-import');
  await expect(importRow).toBeVisible();
  await expect(importRow.locator('.guided-import__button').first()).toBeVisible();
  await expect(importRow.locator('.guided-import__button').first()).toContainText('Upload photos');
  await expect(importRow.locator('.guided-import__button').nth(1)).toContainText('Import from URL');
  const uploadButton = importRow.locator('.button--primary');
  await expect(uploadButton).toHaveCount(1);

  // The cover is positional: there is no cover picker and no special page.
  await expect(studio.locator('.guided-cover-toggle')).toHaveCount(0);
  await expect(studio.locator('.guided-cover-hint')).toHaveCount(0);
});

test('dragging a page reorders the list as the pointer moves', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  const buffer = fs.readFileSync('public/icon-192.png');
  await studio.locator('input[type="file"]').first().setInputFiles([
    { name: 'drag-1.png', mimeType: 'image/png', buffer },
    { name: 'drag-2.png', mimeType: 'image/png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });
  await studio.locator('.guided-template').first().click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(1);

  // A second page from a re-used photo (used photos live in the folded tray).
  await studio.locator('.guided-used__toggle').click();
  await studio.locator('.guided-used .guided-photo-cell').filter({ hasText: 'drag-1' }).locator('.ai-library-item').click();
  await studio.locator('.guided-template').first().click();
  await expect(studio.locator('.guided-result-card')).toHaveCount(2);

  const before = await studio.locator('.guided-result-card').evaluateAll((cards) =>
    cards.map((card) => (card as HTMLElement).dataset.pageId),
  );
  expect(before.length).toBe(2);

  // The list reorders during dragover, so the gap the user sees is the drop
  // position; releasing keeps it.
  await studio.evaluate(() => {
    const handle = document.querySelectorAll('.guided-drag-handle')[0] as HTMLElement;
    const target = document.querySelectorAll('.guided-result-card')[1] as HTMLElement;
    const dataTransfer = new DataTransfer();
    handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer, clientY: rect.bottom - 4 }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
    handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
  });

  const after = await studio.locator('.guided-result-card').evaluateAll((cards) =>
    cards.map((card) => (card as HTMLElement).dataset.pageId),
  );
  expect(after[0]).toBe(before[1]);
  expect(after[1]).toBe(before[0]);
});
