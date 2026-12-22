// The server page appears at once and always belongs to the selected server,
// however slowly the platform answers.
import { test, expect, request as apiRequest } from '@playwright/test';

let admin;
test.beforeAll(async () => {
  admin = await apiRequest.newContext({ extraHTTPHeaders: { origin: process.env.E2E_ADMIN_URL, 'x-panel-request': '1' } });
  await admin.post(`${process.env.E2E_ADMIN_URL}/api/auth/login`, { data: { email: 'admin@example.com', password: 'correct-horse-battery' } });
  const users = await (await admin.get(`${process.env.E2E_ADMIN_URL}/api/admin/users`)).json();
  const lena = users.find((u) => u.email === 'lena@example.com');
  const r = await admin.put(`${process.env.E2E_ADMIN_URL}/api/admin/vms/102`, { data: { userId: lena.id, label: 'Second server' } });
  expect(r.ok()).toBeTruthy();
});
test.afterAll(async () => {
  await admin.delete(`${process.env.E2E_ADMIN_URL}/api/admin/vms/102`);
  await admin.dispose();
});

const signIn = async (page) => {
  await page.goto(process.env.E2E_CUSTOMER_URL);
  await page.locator('#login-form [name=email]').fill('lena@example.com');
  await page.locator('#login-form [name=password]').fill('another-long-password');
  await page.locator('#login-form button[type=submit]').click();
  await expect(page.locator('#app-view')).toBeVisible();
};

/** Holds matching requests until release() is called. */
async function hold(page, url) {
  let release;
  const gate = new Promise((ok) => { release = ok; });
  await page.route(url, async (route) => { await gate; await route.continue(); });
  return release;
}

test('a late answer never replaces the page of the server selected since', async ({ page }) => {
  await signIn(page);
  const release = await hold(page, '**/api/vms/101');
  await page.locator('.unit[data-vmid="101"]').click();
  // the page is there at once, without any power button yet
  await expect(page.locator('#detail h1')).toHaveText('Lena web');
  await expect(page.locator('#detail')).toContainText('Loading server details');
  await expect(page.locator('[data-power]')).toHaveCount(0);

  await page.locator('.unit[data-vmid="102"]').click();
  await expect(page.locator('#detail h1')).toHaveText('Second server');

  const late = page.waitForResponse('**/api/vms/101');
  release();
  await (await late).finished();
  await page.waitForTimeout(250);
  await expect(page.locator('#detail h1')).toHaveText('Second server');
  await expect(page.locator('.specs')).toContainText('102');
});

test('specs and power actions do not wait for the IP addresses', async ({ page }) => {
  await signIn(page);
  const release = await hold(page, '**/api/vms/102/ips');
  await page.locator('.unit[data-vmid="102"]').click();
  await expect(page.locator('.specs')).toContainText('Server ID');
  await expect(page.locator('[data-power="shutdown"]')).toBeEnabled();
  await expect(page.locator('#ip-list')).toContainText('Looking up addresses');
  release();
  await expect(page.locator('#ip-list')).toContainText('10.0.0.102');
});

test('CPU and memory are shown on the server page and refresh by themselves', async ({ page }) => {
  await signIn(page);
  let cpu = 0.42;
  await page.route('**/api/vms/102/status', (route) => route.fulfill({
    json: { status: 'running', cpu, cores: 2, mem: 1024 ** 3, maxmem: 4 * 1024 ** 3 },
  }));
  await page.locator('.unit[data-vmid="102"]').click();
  await expect(page.locator('[data-live="cpu"] .live-value')).toHaveText('42%');
  await expect(page.locator('[data-live="mem"] .live-value')).toHaveText('25%');
  cpu = 0.9;
  await expect(page.locator('[data-live="cpu"] .live-value')).toHaveText('90%');
  // still there on the other tabs
  await page.locator('[data-tab="snapshots"]').click();
  await expect(page.locator('[data-live="cpu"]')).toBeVisible();
});
