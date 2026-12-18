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

  // Save and share persists the new folio and creates its public link in one
  // action, so the panel now shows the live link instead of "Save first".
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

test('saving keeps a folio private and Share project saves pending edits before publishing', async ({ page }) => {
  await signIn(page, '/editor/new');
  const titleInput = page
    .locator('.editor-panel--project-primary')
    .getByRole('textbox', { name: 'Title', exact: true });
  await titleInput.fill('Private first draft');
  await page.getByRole('button', { name: 'Save folio' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/, { timeout: 20_000 });

  // Saving alone must not publish the folio.
  await expect(page.getByLabel('Share link')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share project' })).toBeVisible();

  await titleInput.fill('Published after latest edit');
  await page.getByRole('button', { name: 'Share project' }).click();
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });
  const link = await page.getByLabel('Share link').inputValue();
  expect(link).toContain('/project/');

  await page.goto(link);
  await expect(page.getByText('Published after latest edit').first()).toBeVisible({ timeout: 20_000 });
});

test('Copy public link saves pending edits before copying', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page, '/editor/new');
  const titleInput = page
    .locator('.editor-panel--project-primary')
    .getByRole('textbox', { name: 'Title', exact: true });
  await titleInput.fill('Copy draft');
  await page.getByRole('button', { name: 'Share project' }).click();
  await page.locator('.confirm-dialog').getByRole('button', { name: 'Save and share' }).click();
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });
  const link = await page.getByLabel('Share link').inputValue();

  await titleInput.fill('Copied after edit');
  const saved = page.waitForResponse(
    (response) =>
      /\/api\/projects\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Copy public link' }).click();
  await saved;
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

  await page.goto(link);
  await expect(page.getByText('Copied after edit').first()).toBeVisible({ timeout: 20_000 });
});

test('regenerating the share link asks first and rotates the URL', async ({ page }) => {
  await signIn(page, '/editor/new');
  await page.getByRole('button', { name: 'Share project' }).click();
  await page.locator('.confirm-dialog').getByRole('button', { name: 'Save and share' }).click();
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });
  const original = await page.getByLabel('Share link').inputValue();

  await page.getByLabel('More share actions').click();
  await page.getByRole('menuitem', { name: 'Regenerate' }).click();
  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toContainText('Regenerate the public share link?');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Share link')).toHaveValue(original);

  await page.getByLabel('More share actions').click();
  await page.getByRole('menuitem', { name: 'Regenerate' }).click();
  await page.locator('.confirm-dialog').getByRole('button', { name: 'Regenerate link' }).click();
  await expect(page.getByLabel('Share link')).not.toHaveValue(original, { timeout: 20_000 });
});

test('a failed share save shows an inline error with a working retry', async ({ page }) => {
  await signIn(page, '/editor/new');
  await page
    .locator('.editor-panel--project-primary')
    .getByRole('textbox', { name: 'Title', exact: true })
    .fill('Retry share');
  let fail = true;
  await page.route(/\/api\/projects$/, async (route) => {
    if (route.request().method() === 'POST' && fail) {
      await route.fulfill({ status: 500, json: { error: 'Storage is busy. Try again.' } });
      return;
    }
    await route.continue();
  });

  await page.getByRole('button', { name: 'Share project' }).click();
  await page.locator('.confirm-dialog').getByRole('button', { name: 'Save and share' }).click();
  const error = page.locator('.editor-share-error');
  await expect(error).toBeVisible({ timeout: 20_000 });
  await expect(error).toContainText('Storage is busy. Try again.');
  await expect(page).toHaveURL(/\/editor\/new$/);

  fail = false;
  await error.getByRole('button', { name: 'Try again' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/, { timeout: 20_000 });
  await expect(error).toHaveCount(0);
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });
});
