import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('zh final rail + guided', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await signIn(page, '/editor');
  await page.evaluate(() => window.localStorage.setItem('finalfolio-locale', 'zh'));
  await page.reload();
  await expect(page.locator('.editor-stage')).toBeVisible();
  await page.locator('.editor-panel--project-primary').screenshot({ path: '/tmp/opencode/v66-zh-project.png' });

  await page.addInitScript(() => {
    try {
      window.localStorage.removeItem('finalfolio-editor-entry');
    } catch {
      // ignore
    }
  });
  await page.goto('/editor');
  const studio = page.locator('.guided-screen');
  if (await studio.isVisible().catch(() => false)) {
    const buffer = fs.readFileSync('public/icon-192.png');
    await studio.locator('input[type="file"]').setInputFiles(
      Array.from({ length: 5 }, (_, i) => ({ name: `s${i}.png`, mimeType: 'image/png', buffer })),
    );
    await expect(studio.locator('.ai-library-item.is-selected')).toHaveCount(5, { timeout: 30_000 });
    await studio.getByRole('button', { name: '继续' }).click();
    await studio.getByRole('button', { name: '全选' }).click();
    await page.waitForTimeout(500);
    await page.locator('.guided-combo').first().click();
    await page.waitForTimeout(600);
    await page.locator('.guided-results').screenshot({ path: '/tmp/opencode/v66-zh-arranged.png' });
    await page.screenshot({ path: '/tmp/opencode/v66-zh-guided.png' });
  } else {
    console.log('guided not open');
  }
});
