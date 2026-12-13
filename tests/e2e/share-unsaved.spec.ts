import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('sharing an unsaved folio offers to save it first', async ({ page }) => {
  await signIn(page, '/editor/new');

  // A draft with a title but no server record.
  const title = `Unsaved share ${Date.now()}`;
  await page
    .locator('.editor-panel--project-primary')
    .getByRole('textbox', { name: 'Title', exact: true })
    .fill(title);

  await page.getByRole('button', { name: 'Share project' }).click();
  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Save this folio before sharing?');

  await dialog.getByRole('button', { name: 'Save and share' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/, { timeout: 20_000 });

  // The save creates the share link (Save folio does this for a new folio), so
  // the panel now shows the live link instead of "Save first".
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });
  expect(await page.getByLabel('Share link').inputValue()).toContain('/project/');
});

test('cancelling the save leaves the folio unsaved', async ({ page }) => {
  await signIn(page, '/editor/new');
  await page.getByRole('button', { name: 'Share project' }).click();
  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Not now' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/editor\/new$/);
  await expect(page.getByLabel('Share link')).toHaveCount(0);
});
