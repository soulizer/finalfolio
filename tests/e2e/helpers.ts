import { expect, type Page } from '@playwright/test';

function escapePathForRegex(pathname: string) {
  return pathname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function signIn(page: Page, nextPath = '/account') {
  // `/editor` is the works chooser now; tests exercise the editor itself.
  const targetPath = nextPath === '/editor' ? '/editor/new' : nextPath;
  await page.goto(`/auth?next=${encodeURIComponent(targetPath)}`);
  await page.getByLabel('Email or username').fill('e2e-user@example.com');
  await page.getByLabel('Password').fill('Password123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${escapePathForRegex(targetPath)}(?:$|\\?)`));
}

/**
 * Opens the page-layout dialog from the selected page's action row. The dialog
 * starts filtered to that page's photo capacity; pass all: true for every
 * layout (e.g. when asserting on saved custom layouts).
 */
export async function openLayoutPicker(page: Page, options: { all?: boolean } = {}) {
  await page
    .locator('.page-chip.is-active')
    .getByRole('button', { name: 'Choose the layout for this page' })
    .click();
  const dialog = page.locator('.layout-picker-dialog');
  await expect(dialog).toBeVisible();
  if (options.all) {
    await dialog.getByRole('button', { name: 'All layouts' }).click();
  }
  return dialog;
}

export async function signInAs(page: Page, email: string, password: string, nextPath = '/account') {
  await page.goto(`/auth?next=${encodeURIComponent(nextPath)}`);
  await page.getByLabel('Email or username').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${escapePathForRegex(nextPath)}(?:$|\\?)`));
}
