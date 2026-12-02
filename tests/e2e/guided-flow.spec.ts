import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// The photo-first entry is only used by the first spec; the rest of the suite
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

  const studio = page.locator('.guided-dialog');
  await expect(studio).toBeVisible();
  await expect(studio.getByRole('heading', { name: 'Build a folio from your photos' })).toBeVisible();

  // Upload two photos from inside the guided flow.
  const buffer = fs.readFileSync('public/icon-192.png');
  await studio.locator('input[type="file"]').setInputFiles([
    { name: 'guided-1.png', mimeType: 'image/png', buffer },
    { name: 'guided-2.png', mimeType: 'image/png', buffer },
  ]);
  await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(2, { timeout: 30_000 });

  await studio.getByRole('button', { name: 'Continue' }).click();

  // The cover defaults to the first photo and an ending is optional.
  await expect(studio.getByRole('heading', { name: 'Choose the cover' })).toBeVisible();
  await expect(studio.locator('.guided-photo-row').first().locator('.ai-library-item.is-selected')).toHaveCount(1);
  await expect(studio.getByRole('button', { name: 'No ending photo' })).toBeVisible();

  await studio.getByRole('button', { name: 'Continue' }).click();

  // Arranging: nothing is placed yet, and the tray offers the remaining photo.
  await expect(studio.getByRole('heading', { name: 'Unplaced photos' })).toBeVisible();
  await studio.getByRole('button', { name: 'Arrange the rest' }).click();
  await expect(studio.locator('.guided-page-card')).toHaveCount(2);

  await studio.getByRole('button', { name: 'Continue' }).click();

  // One text card per page; AI copy fills the fields from the photo context.
  await page.route('**/api/ai/copy', async (route) => {
    const body = route.request().postDataJSON() as { pages: unknown[] };
    await route.fulfill({
      json: { pages: body.pages.map((_page, index) => ({ title: `AI title ${index + 1}`, deck: 'AI deck' })) },
    });
  });
  await expect(studio.getByRole('heading', { name: 'Write the copy' })).toBeVisible();
  const cards = await studio.locator('.guided-text-card').count();
  expect(cards).toBe(2);

  await studio.getByRole('button', { name: 'Write with AI' }).click();
  await expect(studio.locator('.guided-text-card').first().getByLabel('Title')).toHaveValue('AI title 1');

  await studio.getByRole('button', { name: 'Finish and edit' }).click();
  await expect(studio).toHaveCount(0);
  await expect(page.locator('.page-chip')).toHaveCount(2);
  await expect(page.locator('.page-chip').first()).toContainText('AI title 1');
});

test('the layout picker filters by photo count', async ({ page }) => {
  await signIn(page, '/editor');
  const filter = page.getByRole('group', { name: 'Filter layouts by photo count' });
  await expect(filter).toBeVisible();

  await filter.getByRole('button', { name: '2 photos' }).click();
  const cards = page.locator('.editor-panel--layout .layout-card');
  await expect(cards.filter({ hasText: 'Diptych' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'Grid' })).toHaveCount(0);

  await filter.getByRole('button', { name: 'All layouts' }).click();
  await expect(cards.filter({ hasText: 'Grid' })).toHaveCount(1);
});
