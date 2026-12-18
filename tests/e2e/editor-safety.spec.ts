import { expect, test } from '@playwright/test';
import { openLayoutPicker, signIn } from './helpers';

test('starting a new draft asks before discarding unsaved work', async ({ page }) => {
  await signIn(page, '/editor/new');
  const title = page.locator('.editor-panel--project-primary input').first();
  await title.fill('Unsaved folio');
  await page.getByRole('button', { name: 'New draft' }).click();

  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toContainText('Start a new folio?');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(title).toHaveValue('Unsaved folio');

  await page.getByRole('button', { name: 'New draft' }).click();
  await dialog.getByRole('button', { name: 'Start new' }).click();
  await expect(page.locator('.editor-panel--project-primary input').first()).not.toHaveValue('Unsaved folio');
});

test('leaving the editor through an account button asks first', async ({ page }) => {
  await signIn(page, '/editor/new');
  await page.locator('.editor-panel--project-primary input').first().fill('Unsaved folio');
  await page.getByRole('button', { name: 'My Account' }).click();

  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toContainText('Leave this folio?');
  await dialog.getByRole('button', { name: 'Stay' }).click();
  await expect(page).toHaveURL(/\/editor\/new$/);
});

test('the layout dialog keeps keyboard focus inside', async ({ page }) => {
  await signIn(page, '/editor/new');
  const picker = await openLayoutPicker(page);
  for (let index = 0; index < 24; index += 1) {
    await page.keyboard.press('Tab');
  }
  const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('.layout-picker-dialog')));
  expect(inside).toBe(true);
  await picker.getByRole('button', { name: 'Close' }).click();
});

test('the share menu supports keyboard navigation and Escape', async ({ page }) => {
  await signIn(page, '/editor/new');
  await page.getByRole('button', { name: 'Save folio' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/);
  await page.getByRole('button', { name: 'Share project' }).click();
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });

  const trigger = page.getByLabel('More share actions');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.locator('.menu-button__panel');
  await expect(menu).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('role')))
    .toBe('menuitem');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
    .toBe('More share actions');
});
