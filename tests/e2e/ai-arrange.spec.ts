import { expect, test } from '@playwright/test';
import { signIn, signInAs } from './helpers';

const status = {
  enabled: true,
  prompt: 'Mock prompt for AI arrangement.',
  maxImages: 50,
  userTotalLimit: 5,
  dailyLimit: 2,
  usage: { total: 0, daily: 0, day: '2026-11-17' },
  remaining: { total: 5, daily: 2 },
};

const planPages = [
  {
    template: 'cover',
    theme: 'warm-beige',
    kicker: '',
    title: 'AI cover',
    deck: 'Opening deck',
    body: '',
    caption: 'Cover caption',
    assetIndexes: [0],
  },
  {
    template: 'essay',
    theme: 'warm-beige',
    kicker: 'Note',
    title: 'AI essay',
    deck: 'Essay deck',
    body: 'Mock body copy.',
    caption: 'Essay caption',
    assetIndexes: [0],
  },
];

const bundle = {
  folioTitle: 'AI test folio',
  folioSubtitle: 'Mock subtitle',
  issue: 'AI 01',
  frameRadius: 14,
  prompt: status.prompt,
  providerName: 'Mock AI',
  plans: [
    {
      id: 'plan-1',
      name: 'Quiet editorial',
      style: 'Quiet and spacious',
      summary: 'A restrained two-page opening.',
      pageCount: 2,
      photoCount: 1,
      pages: planPages,
    },
    {
      id: 'plan-2',
      name: 'Visual impact',
      style: 'Bold and direct',
      summary: 'A stronger visual opening.',
      pageCount: 2,
      photoCount: 1,
      pages: planPages,
    },
    {
      id: 'plan-3',
      name: 'Soft journal',
      style: 'Warm and personal',
      summary: 'A softer paper-led sequence.',
      pageCount: 2,
      photoCount: 1,
      pages: planPages,
    },
  ],
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/ai/analyze', (route) =>
    route.fulfill({
      json: {
        profiles: Array.from({ length: 8 }, (_, index) => ({
          index,
          description: 'Mock local photo profile.',
          tags: ['scene:studio', 'style:quiet', 'colour:warm', 'format:square'],
          subject: { x: 30, y: 25, width: 40, height: 50 },
          aspect: 1,
          orientation: 'square',
        })),
      },
    }),
  );
});

test('AI arrangement previews three plans and applies the chosen one', async ({ page }) => {
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  let plansRequest: {
    existing?: Array<{ template: string; photos: string[] }>;
    mode?: string;
    scope?: string[];
  } | null = null;
  await page.route('**/api/ai/plans', (route) => {
    plansRequest = route.request().postDataJSON();
    return route.fulfill({ json: bundle });
  });
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.ai-style-card')).toHaveCount(4);
  await expect(dialog.locator('.ai-prompt-textarea')).toHaveCount(0);

  await dialog.getByRole('radio', { name: /Visual impact/ }).click();
  await dialog.getByLabel('Your notes (optional)').fill('People-focused, cool tones, 6 pages.');

  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');
  await expect(dialog.locator('.ai-library-item.is-selected')).toHaveCount(1);
  await page.getByRole('button', { name: 'Generate plans' }).click();

  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
  await page.locator('.ai-plan-card').first().click();
  await page.getByRole('button', { name: 'Apply this plan' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.page-chip')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator('.editor-panel--project-primary input').first()).toHaveValue('AI test folio');
  await expect(page.locator('.page-chip em').first()).toContainText('Cover');

  // Applying a plan does not throw the generated plans away: reopening lets
  // the user pick another one instead of regenerating from scratch.
  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Apply this plan' })).toBeVisible();

  // Once the project has pages, the dialog offers an adjustment instead of a
  // silent restart: what to keep, what to change, and the pages themselves are
  // all part of the request.
  await page.getByRole('button', { name: 'Back to photos' }).click();
  const adjust = dialog.locator('.ai-adjust');
  await expect(adjust).toBeVisible();
  await expect(adjust.getByRole('radio', { name: 'The existing layout' })).toHaveAttribute('aria-checked', 'true');
  await expect(adjust.getByRole('button', { name: 'Photo order' })).toHaveAttribute('aria-pressed', 'true');
  await expect(adjust.getByRole('button', { name: 'Layout' })).toHaveAttribute('aria-pressed', 'true');
  await expect(adjust.getByRole('button', { name: 'Copy text' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('.ai-library-item.is-selected')).toHaveCount(1);

  await page.getByRole('button', { name: 'Generate plans' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
  expect(plansRequest?.existing?.length).toBe(2);
  expect(plansRequest?.mode).toBe('adjust');
  expect(plansRequest?.scope).toEqual(['order', 'layout', 'copy']);
});


test('AI arrangement accepts URL imports and reuses them from the library', async ({ page }) => {
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/plans', (route) => route.fulfill({ json: bundle }));
  await page.route('**/api/uploads/from-url', (route) =>
    route.fulfill({
      json: {
        assets: [
          {
            id: 'asset-url-check',
            name: 'URL photo',
            src: '/icon-192.png',
            note: '',
            width: 192,
            height: 192,
          },
        ],
      },
    }),
  );
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Import from URL' }).click();
  await dialog.getByLabel('Image URL').fill('https://example.com/photo.jpg');
  await dialog.getByRole('button', { name: 'Import URL' }).click();
  await expect(dialog.locator('.ai-library-item.is-selected')).toHaveCount(1);
  await expect(dialog.locator('.ai-library-item.is-selected')).toContainText('URL photo');

  await page.getByRole('button', { name: 'Generate plans' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
  await page.getByRole('button', { name: 'Apply this plan' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.page-chip')).toHaveCount(2, { timeout: 20_000 });
});

test('AI arrangement shows account library photos that are not in the draft', async ({ page }) => {
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await signIn(page, '/editor');

  await page.locator('input[type="file"][multiple]').first().setInputFiles('public/icon-192.png');
  await expect(page.locator('.asset-tile').first()).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: 'New draft' }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Lay out with AI' }).click();

  await expect(page.locator('.ai-library-item').first()).toBeVisible();
});

test('reopening AI arrangement keeps generated, unused plans', async ({ page }) => {
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/plans', (route) => route.fulfill({ json: bundle }));
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');
  await page.getByRole('button', { name: 'Generate plans' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Apply this plan' })).toBeVisible();

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Apply this plan' })).toBeVisible();
});

test('AI plans are padded to an even page count', async ({ page }) => {
  const oddBundle = {
    ...bundle,
    plans: [
      {
        ...bundle.plans[0],
        id: 'odd-plan',
        pages: [...planPages, planPages[0]],
        pageCount: 3,
      },
    ],
  };
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/plans', (route) => route.fulfill({ json: oddBundle }));
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');
  await page.getByRole('button', { name: 'Generate plans' }).click();

  const firstPlan = page.locator('.ai-plan-card').first();
  await expect(firstPlan).toContainText('4 pages');
});

test('AI plans without titles still produce saveable pages', async ({ page }) => {
  const untitledBundle = {
    ...bundle,
    plans: [
      {
        ...bundle.plans[0],
        id: 'untitled-plan',
        pageCount: 3,
        pages: [
          { ...planPages[0], title: '' },
          { ...planPages[1], title: '' },
          { ...planPages[0], title: '' },
        ],
      },
    ],
  };
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/plans', (route) => route.fulfill({ json: untitledBundle }));
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');
  await page.getByRole('button', { name: 'Generate plans' }).click();
  await page.getByRole('button', { name: 'Apply this plan' }).click();
  await expect(dialog).toHaveCount(0);

  // The empty titles from the provider (and the padding page we add) must be
  // filled before the project reaches the server, which rejects empty titles.
  await expect(page.locator('.page-chip').filter({ hasText: 'Untitled page' })).toHaveCount(0);
  await expect(page.locator('.panel-note--status')).not.toContainText('Page title is required');
  await page.getByRole('button', { name: 'Save folio' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/, { timeout: 20_000 });
});

test('AI arrangement asks guests to sign in first', async ({ page }) => {
  await page.goto('/editor/new');
  await expect(page.getByRole('button', { name: 'Lay out with AI' })).toBeVisible();
  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  await expect(page).toHaveURL(/\/auth\?next=/);
});


test('admin AI pool saves a provider and its ordering fields', async ({ page }) => {
  await signInAs(page, 'e2e-admin@example.com', 'Password123!', '/admin');
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  await expect(page.locator('.admin-page--ai')).toBeVisible();

  const prompt = page.locator('.admin-ai-prompt__textarea');
  await expect(prompt).toHaveJSProperty('readOnly', true);
  await page.getByRole('button', { name: 'Edit prompt' }).click();
  await expect(prompt).toHaveJSProperty('readOnly', false);
  await page.getByRole('button', { name: 'Done editing' }).click();
  await expect(prompt).toHaveJSProperty('readOnly', true);

  await page.getByRole('button', { name: 'Add interface' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add interface' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name').fill('Mock provider');
  await dialog.getByLabel('Model').fill('mock-model');
  await dialog.getByLabel('Base URL').fill('http://127.0.0.1:4180/v1');
  await dialog.getByLabel('API key').fill('sk-mock-1234');
  await dialog.getByRole('button', { name: 'Save interface' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.admin-notice')).toContainText('AI settings saved.');
  await expect(page.locator('.admin-ai-provider-card').filter({ hasText: 'Mock provider' })).toBeVisible();
});

test('admin can adjust per-account AI usage counts', async ({ page }) => {
  await signInAs(page, 'e2e-admin@example.com', 'Password123!', '/admin');
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const row = page.locator('.admin-ai-usage__row').filter({ hasText: 'e2e-user@example.com' }).first();
  await expect(row).toBeVisible();
  const inputs = row.locator('input');
  const totalBefore = await inputs.nth(0).inputValue();
  const dailyBefore = await inputs.nth(1).inputValue();

  await inputs.nth(0).fill('4');
  await inputs.nth(1).fill('3');
  await row.getByRole('button', { name: 'Save usage' }).click();
  await expect(page.locator('.admin-inline-note')).toContainText('e2e-user@example.com');
  await expect(row).toContainText('Used 4 total · 3 today');

  await inputs.nth(0).fill(totalBefore);
  await inputs.nth(1).fill(dailyBefore);
  await row.getByRole('button', { name: 'Save usage' }).click();
});

test('a blank page title saved in an old draft is healed before saving', async ({ page }) => {
  await signIn(page, '/editor');
  await page.locator('.editor-panel').first().waitFor({ state: 'visible' });
  await page.waitForTimeout(600);

  await page.evaluate(() => {
    const raw = window.localStorage.getItem('finalfolio-project-draft-v2');
    if (!raw) return;
    const draft = JSON.parse(raw);
    if (Array.isArray(draft.pages) && draft.pages.length) {
      draft.pages[0].title = '';
      window.localStorage.setItem('finalfolio-project-draft-v2', JSON.stringify(draft));
    }
  });

  await page.reload();
  await page.locator('.editor-panel').first().waitFor({ state: 'visible' });
  const pageTitleField = page.locator('.editor-panel__section--text textarea').first();
  await expect(pageTitleField).not.toHaveValue('');
  await page.getByRole('button', { name: 'Save folio' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/, { timeout: 20_000 });
});

test('AI frames apply the chosen crop and keep it after saving', async ({ page }) => {
  const framesBundle = {
    ...bundle,
    fonts: { title: 'serif-cn', deck: 'serif-cn', caption: 'sans-cn', body: 'sans-cn' },
    plans: [
      {
        id: 'plan-crop',
        name: 'Crop test',
        style: 'Subject-aware crops',
        summary: 'A diptych that protects the subject in both frames.',
        pageCount: 1,
        photoCount: 1,
        pages: [
          {
            template: 'diptych',
            theme: 'warm-beige',
            kicker: '',
            title: 'Crop test page',
            deck: '',
            body: '',
            caption: '',
            frames: [
              { slot: 'left', assetIndex: 0, crop: { x: 20, y: 30, scale: 1.6 } },
              { slot: 'right', assetIndex: 0, crop: { x: 80, y: 70, scale: 2 } },
            ],
          },
        ],
      },
    ],
  };
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/plans', (route) => route.fulfill({ json: framesBundle }));
  await signIn(page, '/editor');

  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');
  await expect(dialog.locator('.ai-library-item.is-selected')).toHaveCount(1);
  await page.getByRole('button', { name: 'Generate plans' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(1);
  await page.getByRole('button', { name: 'Apply this plan' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Save folio' }).click();
  await expect(page).toHaveURL(/\/editor\/(?!new$)[a-z0-9_-]+$/);
  const projectId = page.url().split('/editor/')[1];
  const record = await page.request.get(`/api/projects/${projectId}`);
  expect(record.ok()).toBe(true);
  const payload = await record.json();
  const crops = payload.project.pages[0].crops;
  expect(crops.left).toMatchObject({ x: 20, y: 30, scale: 1.6, fit: 'cover' });
  expect(crops.right).toMatchObject({ x: 80, y: 70, scale: 2, fit: 'cover' });
  expect(payload.project.fonts).toMatchObject({
    title: 'serif-cn',
    deck: 'serif-cn',
    caption: 'sans-cn',
    body: 'sans-cn',
  });
});

test('fast mode analyses a photo once and sends the profile instead of the thumbnail', async ({ page }) => {
  let sentImages: Array<{ dataUrl?: string; profile?: { description?: string } }> = [];
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/plans', async (route) => {
    const body = route.request().postDataJSON() as { images?: Array<{ dataUrl?: string; profile?: { description?: string } }> };
    sentImages = body.images ?? [];
    await route.fulfill({ json: bundle });
  });
  await signIn(page, '/editor');
  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');
  await page.getByRole('button', { name: 'Generate plans' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);

  expect(sentImages).toHaveLength(1);
  expect(sentImages[0].dataUrl).toBe('');
  expect(sentImages[0].profile?.description).toContain('Mock local photo profile');
});

test('re-analysing selected photos clears the cached profile and reads them again', async ({ page }) => {
  let analyzeCalls = 0;
  await page.route('**/api/ai/status', (route) => route.fulfill({ json: status }));
  await page.route('**/api/ai/analyze', (route) => {
    analyzeCalls += 1;
    void route.fulfill({
      json: {
        profiles: [
          {
            index: 0,
            description: 'Fresh read of the photo.',
            tags: ['场景:室内', '风格:纪实', '颜色:暖', '画幅:方'],
            subject: { x: 20, y: 20, width: 60, height: 60 },
            aspect: 1,
            orientation: 'square',
          },
        ],
      },
    });
  });
  await page.route('**/api/ai/plans', (route) => route.fulfill({ json: bundle }));
  await signIn(page, '/editor');
  await page.getByRole('button', { name: 'Lay out with AI' }).click();
  const dialog = page.locator('.ai-dialog');
  await dialog.getByRole('button', { name: 'Upload from device' }).click();
  await dialog.locator('input[type="file"]').setInputFiles('public/icon-192.png');

  // The pre-analysis pass reads the photo once before any plan is requested.
  await expect.poll(() => analyzeCalls, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  const before = analyzeCalls;

  await dialog.getByRole('button', { name: 'Re-analyse selected photos' }).click();
  await expect.poll(() => analyzeCalls, { timeout: 10_000 }).toBeGreaterThan(before);

  await page.getByRole('button', { name: 'Generate plans' }).click();
  await expect(page.locator('.ai-plan-card')).toHaveCount(3);
});
