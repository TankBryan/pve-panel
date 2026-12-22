// "Forgot password?" from the sign-in page to the new password. Uses its own
// panel with a mail server, so the test can read the link from the email.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { startStack, waitFor } from '../support/stack.mjs';

const audit = fs.readFileSync(new URL('../support/contrast-audit.js', import.meta.url), 'utf8');
const EMAIL = 'mia@example.com';
let stack;

test.beforeAll(async () => {
  stack = await startStack({ mail: true });
  await stack.customerWith(EMAIL);
  const admin = await stack.adminSession();
  await admin.put('/api/admin/settings/email', {
    host: '127.0.0.1', port: stack.smtp.port, security: 'none', username: 'panel', password: 'mail-secret',
    fromAddress: 'panel@example.com', panelUrl: stack.customerUrl,
  });
});
test.afterAll(async () => { await stack?.stop(); });

test('asks for a link, sets a new password and signs in with it', async ({ page }) => {
  const readable = async () => expect(await page.evaluate(audit)).toEqual([]);

  await page.goto(stack.customerUrl);
  await expect(page.locator('#forgot-link')).toBeVisible();
  await readable();
  await page.locator('#forgot-link').click();
  await page.locator('#forgot-form [name=email]').fill(EMAIL);
  await readable();
  await page.locator('#forgot-form .btn.primary').click();
  await expect(page.locator('#login-2fa')).toContainText('Check your email');

  const mail = await waitFor(() => stack.smtp.messages[0], { what: 'the reset email' });
  const link = /\S+#reset=[A-Za-z0-9_-]+/.exec(mail.text)[0];

  await page.goto('about:blank'); // a mail client opens the link in a new page
  await page.goto(link);
  const form = page.locator('#reset-form');
  await expect(form).toContainText(EMAIL);
  expect(page.url()).not.toContain('#reset'); // removed from the address bar
  await readable();
  await form.locator('[name=password]').fill('a-brand-new-passphrase');
  await form.locator('[name=password2]').fill('a-different-passphrase');
  await form.locator('.btn').click();
  await expect(form.locator('.form-error')).toContainText("don't match");
  await form.locator('[name=password2]').fill('a-brand-new-passphrase');
  await form.locator('.btn').click();

  await expect(page.locator('#login-form [name=email]')).toHaveValue(EMAIL);
  await expect(page.locator('#app-view')).toBeHidden();
  await page.locator('#login-form [name=password]').fill('a-brand-new-passphrase');
  await page.locator('#login-form button[type=submit]').click();
  await expect(page.locator('#app-view')).toBeVisible();

  // the same link again
  await page.goto('about:blank');
  await page.goto(link);
  await expect(page.locator('#login-2fa')).toContainText('This link is not valid');
  await page.locator('#login-2fa [data-back]').click();
  await expect(page.locator('#login-form')).toBeVisible();
});
