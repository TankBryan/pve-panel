import { test, expect } from '@playwright/test';

const EMAIL = 'pw-change@example.com';

test('changes the password on the account page, with validation and errors', async ({ page, request }) => {
  const admin = process.env.E2E_ADMIN_URL;
  await request.post(`${admin}/api/auth/login`, { data: { email: 'admin@example.com', password: 'correct-horse-battery' } });
  await request.post(`${admin}/api/admin/users`, { data: { email: EMAIL, password: 'another-long-password' } });

  const signIn = async (password) => {
    await page.locator('#login-form [name=email]').fill(EMAIL);
    await page.locator('#login-form [name=password]').fill(password);
    await page.locator('#login-form button[type=submit]').click();
  };
  await page.goto(process.env.E2E_CUSTOMER_URL);
  await signIn('another-long-password');
  await page.locator('#nav-account').click();

  const form = page.locator('.password-form');
  const fill = async (current, next, repeat = next) => {
    await form.locator('[name=current]').fill(current);
    await form.locator('[name=password]').fill(next);
    await form.locator('[name=password2]').fill(repeat);
    await form.locator('.btn').click();
  };
  await fill('another-long-password', 'a-brand-new-passphrase', 'a-different-passphrase');
  await expect(form.locator('.form-error')).toContainText("don't match");
  await fill('not-the-current-one', 'a-brand-new-passphrase');
  await expect(form.locator('.form-error')).toContainText('current password is not correct');
  await expect(form.locator('.btn')).toBeEnabled();
  await fill('another-long-password', 'a-brand-new-passphrase');
  await expect(page.locator('.toast')).toContainText('password was changed');
  await expect(form.locator('[name=current]')).toHaveValue('');

  await page.reload(); // the new session cookie works
  await expect(page.locator('#app-view')).toBeVisible();
  await page.locator('#logout').click();
  await signIn('a-brand-new-passphrase');
  await expect(page.locator('#app-view')).toBeVisible();
});
