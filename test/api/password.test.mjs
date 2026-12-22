// Self-service password change in the customer portal
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, Session, totp } from '../support/stack.mjs';

const OLD = 'another-long-password';
const NEW = 'a-brand-new-passphrase';

let stack;
before(async () => { stack = await startStack({ env: { SIGNIN_RATE_LIMIT: '100' } }); });
after(async () => { await stack?.stop(); });

const change = (s, currentPassword = OLD, newPassword = NEW) => s.post('/api/account/password', { currentPassword, newPassword });
const login = (s, email, password) => s.post('/api/auth/login', { email, password });
const sql = (text, ...args) => {
  const db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  try { return db.prepare(text).all(...args); } finally { db.close(); }
};
/** Each test gets its own client address, so the per-address limit doesn't carry over. */
let address = 0;
async function customer(email) {
  const s = await stack.customerWith(email);
  s.headers['x-forwarded-for'] = `203.0.113.${++address}`;
  return s;
}

test('changes the password; other sessions end, this one continues', async () => {
  const here = await customer('change@example.com');
  const elsewhere = stack.customer();
  assert.equal((await login(elsewhere, 'change@example.com', OLD)).status, 200);
  const stolen = new Session(stack.customerUrl);
  stolen.cookies = new Map(here.cookies); // a copy of the cookie from before the change

  assert.deepEqual((await here.get('/api/account/password')).json, { available: true, reason: null });
  const r = await change(here);
  assert.equal(r.status, 200, r.text);

  assert.equal((await here.get('/api/vms')).status, 200);
  assert.equal((await elsewhere.get('/api/vms')).status, 401);
  assert.equal((await stolen.get('/api/vms')).status, 401);
  assert.equal((await login(stack.customer(), 'change@example.com', OLD)).status, 401);
  assert.equal((await login(stack.customer(), 'change@example.com', NEW)).status, 200);

  const log = sql("SELECT action, detail FROM audit_log WHERE user_id = ? AND action LIKE 'password%'", here.userId);
  assert.deepEqual(log.map((x) => x.action), ['password_changed']);
  assert.equal(stack.logs().includes(NEW), false, 'passwords never reach the log');
});

test('a wrong current password changes nothing', async () => {
  const c = await customer('wrong@example.com');
  const r = await change(c, 'not-my-password');
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'Your current password is not correct');
  assert.equal((await c.get('/api/vms')).status, 200, 'still signed in');
  assert.equal((await login(stack.customer(), 'wrong@example.com', OLD)).status, 200);
});

test('needs a session', async () => {
  assert.equal((await change(stack.customer())).status, 401);
  assert.equal((await stack.customer().get('/api/account/password')).status, 401);
});

test('refuses new passwords outside the policy', async () => {
  const c = await customer('policy@example.com');
  for (const next of ['short', 'x'.repeat(201), OLD]) {
    assert.equal((await change(c, OLD, next)).status, 400, next.slice(0, 20));
  }
  assert.equal((await c.post('/api/account/password', { newPassword: NEW })).status, 400);
  assert.equal((await login(stack.customer(), 'policy@example.com', OLD)).status, 200);
});

test('five wrong guesses block the account, even from another address', async () => {
  const c = await customer('guess@example.com');
  for (let i = 0; i < 5; i++) assert.equal((await change(c, `wrong-guess-${i}-xx`)).status, 403);
  c.headers['x-forwarded-for'] = '198.51.100.99';
  assert.equal((await change(c)).status, 429, 'even the right password has to wait');
});

test('requests are limited per address', async () => {
  const c = await customer('flood@example.com');
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await c.post('/api/account/password', {})).status);
  assert.equal(codes.at(-1), 429);
});

test('with 2FA on, it stays on; a half-finished sign-in ends with the change', async () => {
  const c = await customer('mfa@example.com');
  const key = (await c.post('/api/account/2fa/setup')).json.key;
  const activated = await c.post('/api/account/2fa/activate', { code: totp(key) });
  assert.equal(activated.status, 200);

  const halfway = stack.customer(); // knows the old password, not yet the code
  assert.deepEqual((await login(halfway, 'mfa@example.com', OLD)).json, { twoFactor: 'verify' });

  assert.equal((await change(c)).status, 200);
  const late = await halfway.post('/api/auth/2fa/verify', { code: activated.json.recoveryCodes[0] });
  assert.equal(late.status, 401);
  assert.equal(late.json.restart, true);

  assert.equal((await c.get('/api/account/2fa')).json.enabled, true);
  assert.deepEqual((await login(stack.customer(), 'mfa@example.com', NEW)).json, { twoFactor: 'verify' });
});

test('accounts without a panel password (single sign-on) cannot set one here', async () => {
  const c = await customer('sso@example.com');
  sql('UPDATE users SET password_set = 0 WHERE id = ?', c.userId);
  assert.deepEqual((await c.get('/api/account/password')).json, { available: false, reason: 'sso' });
  assert.equal((await change(c)).status, 403);
});

test('the admin interface has no such endpoint', async () => {
  const a = await stack.adminSession();
  assert.equal((await change(a)).status, 404);
});
