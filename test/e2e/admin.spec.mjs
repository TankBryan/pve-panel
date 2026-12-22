import { test, expect } from '@playwright/test';

const signIn = async (page) => {
  await page.goto(process.env.E2E_ADMIN_URL);
  await page.locator('#login-form [name=email]').fill('admin@example.com');
  await page.locator('#login-form [name=password]').fill('correct-horse-battery');
  await page.locator('#login-form button[type=submit]').click();
  await expect(page.locator('#vm-rows tr').first()).toBeVisible();
};

test('lists servers with the customer assignment', async ({ page }) => {
  await signIn(page);
  const row = page.locator('tr[data-vmid="101"]');
  await expect(row.locator('select')).toHaveValue(/\d+/);
  await expect(row.locator('[data-server-action="start"]')).toBeVisible();
});

test('customers tab shows the customer', async ({ page }) => {
  await signIn(page);
  await page.locator('[data-admin-tab=users]').click();
  await expect(page.locator('tr[data-user]', { hasText: 'lena@example.com' })).toBeVisible();
});

test('about tab shows the running version', async ({ page }) => {
  await signIn(page);
  await page.locator('[data-admin-tab=about]').click();
  await expect(page.locator('.about-version')).toContainText(/^v\d+\.\d+\.\d+/);
});

test('about tab keeps a fork update and an upstream release apart', async ({ page }) => {
  // The test stack never contacts GitHub: the answer is replaced in the browser.
  await page.route('**/api/admin/about*', async (route) => {
    const about = await (await route.fetch()).json();
    about.update = {
      mode: 'fork', name: 'RevoNexa', image: 'ghcr.io/tankbryan/pve-panel:revonexa',
      checked: true, updateAvailable: true, upToDate: false,
      latest: {
        version: '1.17.0-dev.bbbbbbb', url: 'https://example.test/compare', publishedAt: '2026-12-22T00:00:00Z',
        commitCount: 1, commits: [{ sha: 'b'.repeat(40), title: 'A <b>custom</b> change', url: 'https://example.test/c' }],
      },
      upstream: { checked: true, status: 'pending', latest: { version: '1.18.0', url: 'https://example.test/release' } },
    };
    await route.fulfill({ json: about });
  });
  await signIn(page);
  await page.locator('[data-admin-tab=about]').click();
  const notices = page.locator('.about-notice');
  await expect(notices).toHaveCount(2);
  await expect(notices.nth(0)).toContainText('RevoNexa update available: 1.17.0-dev.bbbbbbb');
  await expect(notices.nth(0)).toContainText('A <b>custom</b> change');
  await expect(notices.nth(1)).toContainText('Upstream 1.18.0 is not in RevoNexa yet');
  await expect(page.locator('#version-badge')).toHaveClass(/has-update/);
});
