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

test('usage graphs show values on hover, zoom, and keep the zoom when refreshed', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install();
  await signIn(page);
  await page.locator('.unit[data-vmid="102"]').click();
  await expect(page.locator('.chart canvas')).toHaveCount(3);

  const cpu = page.locator('[data-chart="cpu"] .u-over');
  await cpu.scrollIntoViewIfNeeded();
  const box = await cpu.boundingBox();
  const at = (share) => page.mouse.move(box.x + box.width * share, box.y + box.height / 2);
  const tip = page.locator('[data-chart="cpu"] .chart-tip');
  /** The time shown by the tooltip near the left edge, i.e. where the range starts. */
  const rangeStart = async () => {
    await at(0.5);
    await at(0.01);
    await page.clock.runFor(100);
    await expect(tip).toContainText('%');
    return tip.locator('strong').textContent();
  };

  const full = await rangeStart();
  await at(0.5);
  await page.mouse.down();
  await at(0.75);
  await page.clock.runFor(100);
  await page.mouse.up();
  await page.clock.runFor(100);
  const narrowed = await rangeStart();
  expect(narrowed).not.toBe(full);

  const refreshed = page.waitForResponse(/\/api\/vms\/102\/rrd/);
  await page.clock.fastForward(61_000);
  await (await refreshed).finished();
  await page.clock.runFor(100);
  expect(await rangeStart()).toBe(narrowed);

  await at(0.5);
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.clock.runFor(100);
  expect(await rangeStart()).not.toBe(narrowed);
  expect(errors).toEqual([]);
});

test('a server is renamed from its Settings tab', async ({ page }) => {
  await signIn(page);
  await page.locator('.unit[data-vmid="102"]').click();
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#rename-form [name=name]').fill('My <b>new</b> name');
  await page.locator('#rename-form button').click();
  await expect(page.locator('#detail h1')).toHaveText('My <b>new</b> name');
  await expect(page.locator('.unit[data-vmid="102"] .unit-name')).toHaveText('My <b>new</b> name');
});

test('the admin writes a note that the customer sees, formatted', async ({ page, browser }) => {
  const adminPage = await (await browser.newContext()).newPage();
  await adminPage.goto(process.env.E2E_ADMIN_URL);
  await adminPage.locator('#login-form [name=email]').fill('admin@example.com');
  await adminPage.locator('#login-form [name=password]').fill('correct-horse-battery');
  await adminPage.locator('#login-form button[type=submit]').click();
  const button = adminPage.locator('tr[data-vmid="102"] [data-server-action="note"]');
  await button.click();
  await adminPage.locator('#note-form textarea').fill(
    '# Access\n\nUse **SSH**, __not__ the *console*.\n\n- port 2222\n- user `ops`\n\n<b>raw</b>');
  await expect(adminPage.locator('#nt-preview strong')).toHaveText('SSH');
  if (process.env.NOTE_SHOTS) await adminPage.screenshot({ path: `${process.env.NOTE_SHOTS}/admin.png` });
  await adminPage.locator('#note-form button[value=ok]').click();
  await expect(adminPage.locator('#note-dialog')).toBeHidden();
  await expect(button).toHaveClass(/has-note/);
  await adminPage.context().close();

  await signIn(page);
  await page.locator('.unit[data-vmid="102"]').click();
  await page.locator('[data-tab="notes"]').click();
  const note = page.locator('.server-note');
  await expect(note.locator('.md-h1')).toHaveText('Access');
  await expect(note.locator('u')).toHaveText('not');
  await expect(note.locator('li')).toHaveCount(2);
  await expect(note).toContainText('<b>raw</b>');
  if (process.env.NOTE_SHOTS) await page.screenshot({ path: `${process.env.NOTE_SHOTS}/customer.png` });
});
