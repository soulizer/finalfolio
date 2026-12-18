import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

async function seedSavedWork(page: import('@playwright/test').Page) {
  await signIn(page, '/editor/new');
  await page.getByRole('button', { name: 'Save folio' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/);
  await page.waitForTimeout(700);
}

test('the editor front door lists saved works with their public state', async ({ page }) => {
  await seedSavedWork(page);
  await page.goto('/editor');
  await expect(page.getByRole('heading', { name: 'Your works' })).toBeVisible();
  const card = page.locator('.works-card').first();
  await expect(card).toBeVisible();
  await expect(card.locator('.works-status')).toHaveText(/Public|Private/);
  await expect(card.getByRole('button', { name: /Edit a copy|Duplicate/ })).toBeVisible();

  // A public work warns before opening the live folio.
  if ((await card.locator('.works-status').innerText()).trim() === 'Public') {
    await card.getByRole('button', { name: 'Continue editing' }).first().click();
    const dialog = page.locator('.confirm-dialog');
    await expect(dialog).toContainText('This folio is public');
    await dialog.getByRole('button', { name: 'Continue editing' }).click();
    await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/);
  }
});

test('starting a new folio from the chooser opens the editor', async ({ page }) => {
  await signIn(page, '/account');
  await page.goto('/editor');
  await expect(page.getByRole('heading', { name: 'Your works' })).toBeVisible();
  await page.getByRole('button', { name: /Start from photos/ }).first().click();
  await expect(page).toHaveURL(/\/editor\/new/);
  // The photo-first entry must land on the guided screen, not wait for the
  // editor shell to paint and open the studio on top of it.
  await expect(page.locator('.guided-screen')).toBeVisible({ timeout: 20_000 });
});

test('Start from photos replaces an existing local draft with the guided studio', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await signIn(page, '/editor/new');
  const studio = page.locator('.guided-screen');
  await expect(studio).toBeVisible();
  await studio.getByRole('button', { name: 'Exit' }).click();

  const title = page.locator('.editor-panel--project-primary input').first();
  await title.fill('Draft to replace');
  // Let the local-draft autosave write before leaving the editor.
  await page.waitForTimeout(1600);
  await page.goto('/editor');
  await expect(page.getByRole('heading', { name: 'Your works' })).toBeVisible();
  await expect(page.locator('.works-draft')).toBeVisible();

  await page.getByRole('button', { name: /Start from photos/ }).first().click();
  const dialog = page.locator('.confirm-dialog');
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole('button', { name: 'Start new' }).click();
  }
  await expect(page).toHaveURL(/\/editor\/new$/);
  await expect(page.locator('.guided-screen')).toBeVisible();
});

test('the share menu closes on an outside click', async ({ page }) => {
  await seedSavedWork(page);
  await page.getByRole('button', { name: 'Share project' }).click();
  await expect(page.getByLabel('Share link')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('More share actions').click();
  const menu = page.locator('.menu-button__panel');
  await expect(menu).toBeVisible();
  await page.locator('.editor-stage').click({ position: { x: 12, y: 12 } });
  await expect(menu).toHaveCount(0);
});

test('project tools are visible without opening a menu', async ({ page }) => {
  await signIn(page, '/editor/new');
  const panel = page.locator('.editor-panel--project-actions');
  const tools = panel.locator('[aria-label="Project tools"]');
  await expect(tools.getByRole('button', { name: 'Duplicate' })).toBeVisible();
  await expect(tools.getByRole('button', { name: 'Archive' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Save template' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Export' })).toHaveClass(/button--primary/);
});


test('the works list does not reload when the window regains focus', async ({ page }) => {
  await seedSavedWork(page);
  await page.goto('/editor');
  const card = page.locator('.works-card').first();
  await expect(card).toBeVisible();
  let projectRequests = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/projects?')) {
      projectRequests += 1;
    }
  });
  await page.waitForTimeout(300);
  const before = projectRequests;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(600);
  await expect(card).toBeVisible();
  await expect(page.getByText('Loading your works…')).toHaveCount(0);
  expect(projectRequests).toBe(before);
});

test('the first-page preview fits inside its frame', async ({ page }) => {
  await seedSavedWork(page);
  await page.goto('/editor');
  const preview = page.locator('.works-card__preview').first();
  await expect(preview).toBeVisible();
  const box = await preview.boundingBox();
  const sheet = await preview.locator('.magazine-sheet').boundingBox();
  expect(box).not.toBeNull();
  expect(sheet).not.toBeNull();
  if (box && sheet) {
    expect(sheet.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(sheet.y).toBeGreaterThanOrEqual(box.y - 1);
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(box.y + box.height + 1);
  }
});
