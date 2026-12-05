import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openLayoutPicker, signIn } from './helpers';

test('destructive row actions are icon-only and confirmed', async ({ page }) => {
  await signIn(page, '/account?section=uploads');

  const image = readFileSync('public/icon-192.png');
  const uploaded = await page.request.post('/api/uploads', {
    multipart: { files: { name: '规则检查.png', mimeType: 'image/png', buffer: image } },
  });
  expect(uploaded.ok()).toBe(true);

  await page.reload();
  await expect(page.locator('.admin-row').first()).toBeVisible({ timeout: 15_000 });

  // House rule: delete is a trash icon with a tooltip, never a text button.
  const deleteButton = page.getByRole('button', { name: 'Delete', exact: true }).first();
  await expect(deleteButton).toBeVisible();
  await expect(deleteButton).toHaveAttribute('title', 'Delete');
  expect((await deleteButton.innerText()).trim()).toBe('');

  // Row actions share one height, and the icon-only delete is square.
  const row = page.locator('.admin-row').first();
  const actionButtons = row.locator('.admin-row__actions > button, .admin-row__actions > a.button');
  const heights = await actionButtons.evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().height),
  );
  expect(new Set(heights).size, 'row action heights').toBe(1);
  const iconBox = await deleteButton.boundingBox();
  expect(iconBox?.width, 'delete icon width').toBe(iconBox?.height);

  // Same skeuomorphic surface as the other buttons: gradient + control shadow.
  const deleteSurface = await deleteButton.evaluate((button) => {
    const style = getComputedStyle(button);
    return { background: style.backgroundImage, shadow: style.boxShadow };
  });
  expect(deleteSurface.background, 'delete icon gradient').toContain('linear-gradient');
  expect(deleteSurface.shadow, 'delete icon shadow').not.toBe('none');

  await deleteButton.click();
  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});

test('mobile row actions keep one height and a square delete icon', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('finalfolio-locale', 'zh'));
  await page.goto('/auth?next=%2Faccount?section=uploads');
  await page.locator('.auth-form input[autocomplete="username"]').fill('e2e-user@example.com');
  await page.locator('.auth-form input[autocomplete="current-password"]').fill('Password123!');
  await page.locator('.auth-form button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname.startsWith('/account'));

  const image = readFileSync('public/icon-192.png');
  const uploaded = await page.request.post('/api/uploads', {
    multipart: { files: { name: '移动端规则.png', mimeType: 'image/png', buffer: image } },
  });
  expect(uploaded.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('.admin-row').first()).toBeVisible({ timeout: 15_000 });

  const row = page.locator('.admin-row').first();
  const actionButtons = row.locator('.admin-row__actions > button, .admin-row__actions > a.button');
  const boxes = await actionButtons.evaluateAll((buttons) =>
    buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  for (const box of boxes) {
    expect(box.height, 'mobile row action height').toBe(44);
  }
  const deleteButton = page.getByRole('button', { name: '删除', exact: true }).first();
  const iconBox = await deleteButton.boundingBox();
  expect(iconBox?.width, 'mobile delete icon width').toBe(44);
  expect(iconBox?.height, 'mobile delete icon height').toBe(44);

  await context.close();
});

test('account rows can be selected from the keyboard', async ({ page }) => {
  await signIn(page, '/account?section=uploads');

  const image = readFileSync('public/icon-192.png');
  const uploaded = await page.request.post('/api/uploads', {
    multipart: { files: { name: '键盘选择.png', mimeType: 'image/png', buffer: image } },
  });
  expect(uploaded.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('.admin-row').first()).toBeVisible({ timeout: 15_000 });

  await page.locator('.admin-row__main').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.admin-detail-card__title')).toBeVisible({ timeout: 10_000 });
});

test('danger buttons keep light text on the red surface', async ({ page }) => {
  await page.goto('/');
  const style = await page.evaluate(() => {
    const button = document.createElement('button');
    button.className = 'button button--small button--danger';
    button.textContent = 'Delete';
    document.body.appendChild(button);
    const computed = getComputedStyle(button);
    return { color: computed.color, background: computed.backgroundImage };
  });
  expect(style.color).toBe('rgb(255, 247, 247)');
  expect(style.background).toContain('122, 46, 46');
});

test('primary buttons keep their dark shadow on hover and press down', async ({ page }) => {
  await page.goto('/auth');
  await expect(page.locator('.auth-form button[type="submit"]')).toBeVisible();

  const submit = page.locator('.auth-form button[type="submit"]');
  await submit.hover();
  await page.waitForTimeout(220);
  const hover = await submit.evaluate((button) => getComputedStyle(button).boxShadow);
  expect(hover, 'primary hover keeps the dark shadow').toContain('rgba(17, 17, 17, 0.24)');
  expect(hover, 'primary hover has no light top edge').not.toContain('rgba(255, 255, 255, 0.98)');

  await page.mouse.down();
  await page.waitForTimeout(180);
  const active = await submit.evaluate((button) => {
    const style = getComputedStyle(button);
    return { transform: style.transform, shadow: style.boxShadow };
  });
  expect(active.transform, 'pressed button moves down').not.toBe('none');
  expect(active.shadow, 'pressed primary keeps the dark shadow').toContain('rgba(17, 17, 17, 0.2)');
  await page.mouse.up();
});

test('admin uploads and projects use the same icon-only delete', async ({ browser }) => {
  const userContext = await browser.newContext({ locale: 'en-US' });
  const user = await userContext.newPage();
  await user.goto('/auth?next=%2Feditor');
  await user.locator('.auth-form input[autocomplete="username"]').fill('e2e-user@example.com');
  await user.locator('.auth-form input[autocomplete="current-password"]').fill('Password123!');
  await user.locator('.auth-form button[type="submit"]').click();
  await user.waitForURL((url) => url.pathname.startsWith('/editor'));

  const image = readFileSync('public/icon-192.png');
  const uploaded = await user.request.post('/api/uploads', {
    multipart: { files: { name: 'admin-delete.png', mimeType: 'image/png', buffer: image } },
  });
  expect(uploaded.ok()).toBe(true);
  const created = await user.request.post('/api/projects', {
    data: {
      project: {
        title: 'Admin delete check',
        subtitle: '',
        issue: 'ADM',
        frameRadius: 12,
        fonts: { title: 'default', deck: 'default', caption: 'default', body: 'default' },
        assets: [],
        pages: [
          {
            id: 'adm-p1',
            template: 'cover',
            theme: 'warm-beige',
            kicker: '',
            title: 'P1',
            deck: '',
            body: '',
            caption: '',
            customTemplate: null,
            slots: { hero: null },
            crops: { hero: { x: 50, y: 50, scale: 1, fit: 'cover' } },
          },
        ],
      },
    },
  });
  expect(created.ok()).toBe(true);
  await userContext.close();

  const adminContext = await browser.newContext({ locale: 'en-US' });
  const page = await adminContext.newPage();
  await page.goto('/auth?next=%2Fadmin');
  await page.locator('.auth-form input[autocomplete="username"]').fill('e2e-admin@example.com');
  await page.locator('.auth-form input[autocomplete="current-password"]').fill('Password123!');
  await page.locator('.auth-form button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname.startsWith('/admin'));

  for (const section of ['uploads', 'projects']) {
    await page.goto(`/admin?section=${section}`, { waitUntil: 'networkidle' });
    const row = page.locator('.admin-row').first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    const deleteButton = row.getByRole('button', { name: 'Delete', exact: true });
    await expect(deleteButton).toBeVisible();
    expect((await deleteButton.innerText()).trim(), `${section} delete is icon-only`).toBe('');
    const deleteBox = await deleteButton.boundingBox();
    expect(deleteBox?.width, `${section} delete width`).toBe(deleteBox?.height);
    const firstAction = row.locator('.admin-row__actions .button').first();
    const actionBox = await firstAction.boundingBox();
    expect(actionBox?.height, `${section} row action height`).toBe(deleteBox?.height);
  }

  await adminContext.close();
});

test('the project start entries share one equal row and never clip', async ({ page }) => {
  await signIn(page, '/editor');
  const guided = page.getByRole('button', { name: 'Start from photos' });
  const ai = page.getByRole('button', { name: 'Lay out with AI' });
  const guidedBox = await guided.boundingBox();
  const aiBox = await ai.boundingBox();
  expect(guidedBox && aiBox).toBeTruthy();
  if (!guidedBox || !aiBox) {
    return;
  }
  expect(Math.abs(guidedBox.y - aiBox.y)).toBeLessThan(2);
  expect(Math.abs(guidedBox.width - aiBox.width)).toBeLessThan(2);
  for (const locator of [guided, ai]) {
    expect(
      await locator.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true);
  }
  const templates = await page.getByRole('button', { name: 'Project templates' }).boundingBox();
  expect(templates?.width ?? 0).toBeGreaterThan(guidedBox.width * 2);
});

test('layout schematics share one copy scale and a soft overlay', async ({ page }) => {
  await signIn(page, '/editor');
  const picker = await openLayoutPicker(page, { all: true });
  const stats = await picker.evaluate((root) => {
    const svgs = Array.from(root.querySelectorAll('.layout-thumb__svg'));
    const titles = svgs.flatMap((svg) =>
      Array.from(svg.querySelectorAll('rect[height="5.8"]')).map((rect) => rect.getAttribute('fill')),
    );
    const stops = Array.from(root.querySelectorAll('.layout-thumb__svg linearGradient stop')).map((stop) =>
      Number(stop.getAttribute('stop-opacity') ?? 0),
    );
    return {
      cards: svgs.length,
      titleFills: Array.from(new Set(titles)),
      inkTitles: titles.filter((fill) => fill === 'rgba(17, 17, 17, 0.44)').length,
      maxScrim: Math.max(...stops),
    };
  });
  expect(stats.cards).toBeGreaterThanOrEqual(20);
  expect(stats.inkTitles).toBeGreaterThan(10);
  // Ink titles are one exact fill across every layout; overlays use one white.
  expect(
    stats.titleFills.every(
      (fill) => fill === 'rgba(17, 17, 17, 0.44)' || fill === 'rgba(255, 255, 255, 0.94)',
    ),
  ).toBe(true);
  // Text-on-image schematics use a soft scrim, never a black band.
  expect(stats.maxScrim).toBeLessThanOrEqual(0.32);
});

test('AI entry points are marked experimental', async ({ page }) => {
  await signIn(page, '/editor');
  await expect(page.locator('.editor-project-ai .experimental-badge')).toHaveText('Beta');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.experimental-badge')).toHaveText('Experimental');
  await dialog.getByRole('button', { name: 'Close' }).click();
});
