import { expect, type Page } from '@playwright/test';

function escapePathForRegex(pathname: string) {
  return pathname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function signIn(page: Page, nextPath = '/account') {
  await page.goto(`/auth?next=${encodeURIComponent(nextPath)}`);
  await page.getByLabel('Email or username').fill('e2e-user@example.com');
  await page.getByLabel('Password').fill('Password123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${escapePathForRegex(nextPath)}(?:$|\\?)`));
}

/** Opens the page-layout dialog from the sequence row and returns it. */
export async function openLayoutPicker(page: Page) {
  await page.getByRole('button', { name: 'Layout', exact: true }).first().click();
  const dialog = page.locator('.layout-picker-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function signInAs(page: Page, email: string, password: string, nextPath = '/account') {
  await page.goto(`/auth?next=${encodeURIComponent(nextPath)}`);
  await page.getByLabel('Email or username').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${escapePathForRegex(nextPath)}(?:$|\\?)`));
}
