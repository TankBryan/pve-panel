// "Forgot password?": emailed one-time links in the customer portal
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startStack, totp, waitFor, sleep, ADMIN } from '../support/stack.mjs';

const OLD = 'another-long-password';
const NEW = 'a-brand-new-passphrase';
const PANEL = 'https://panel.example.com';

let stack, admin;
before(async () => {
  stack = await startStack({ mail: true, env: { SIGNIN_RATE_LIMIT: '100' } });
  admin = await stack.adminSession();
});
after(async () => { await stack?.stop(); });

const mailSettings = (over = {}) => ({
  host: '127.0.0.1', port: stack.smtp.port, security: 'none', username: 'panel', password: 'mail-secret',
  fromAddress: 'panel@example.com', panelUrl: PANEL, ...over,
});
const sql = (text, ...args) => {
  const db = new DatabaseSync(path.join(stack.dir, 'panel.db'));
  try { return db.prepare(text).all(...args); } finally { db.close(); }
};
/** A visitor with their own client address, so per-address limits don't carry over. */
let address = 0;
const visitor = () => {
  const s = stack.customer();
  s.headers['x-forwarded-for'] = `203.0.113.${++address}`;
  return s;
};
const forgot = (email, s = visitor()) => s.post('/api/password/forgot', { email });
const check = (token) => visitor().post('/api/password/reset/check', { token });
const reset = (token, password = NEW, s = visitor()) => s.post('/api/password/reset', { token, password });
const login = (email, password) => visitor().post('/api/auth/login', { email, password });
const mailsTo = (email) => stack.smtp.messages.filter((m) => m.to === email);
const tokenOf = (mail) => /#reset=([A-Za-z0-9_-]+)/.exec(mail.text)[1];

/** Asks for a link and returns the token from the email. */
async function linkFor(email, s) {
  const seen = mailsTo(email).length;
  assert.equal((await forgot(email, s)).status, 202);
  const mail = await waitFor(() => mailsTo(email)[seen], { what: `reset email to ${email}`, interval: 50 });
  return tokenOf(mail);
}

test('without email settings the feature is off, for every address alike', async () => {
  assert.equal((await visitor().get('/api/auth/options')).json.passwordReset, false);
  for (const email of [ADMIN.email, 'nobody@example.com']) assert.equal((await forgot(email)).status, 503);
  assert.equal((await admin.put('/api/admin/settings/email', mailSettings())).status, 200);
  assert.equal((await visitor().get('/api/auth/options')).json.passwordReset, true);
});

test('request, email, new password: single use, sessions end, nobody is signed in', async () => {
  const c = await stack.customerWith('reset@example.com');
  const spoofing = visitor();
  spoofing.headers['x-forwarded-host'] = 'evil.example.net';
  const token = await linkFor('reset@example.com', spoofing);
  assert.equal(token.length, 43, '256 bits');

  const [mail] = mailsTo('reset@example.com');
  assert.ok(mail.text.includes(`${PANEL}/#reset=${token}`), 'link built from the settings, not the request');
  assert.match(mail.text, /30 minutes/);
  assert.match(mail.text, /ignore this email/);
  const [row] = sql('SELECT reset_token_hash FROM users WHERE id = ?', c.userId);
  assert.equal(row.reset_token_hash, crypto.createHash('sha256').update(token).digest('hex'));

  assert.deepEqual((await check(token)).json, { valid: true, email: 'reset@example.com' });
  const who = visitor();
  const r = await reset(token, NEW, who);
  assert.equal(r.status, 200, r.text);
  assert.equal(who.cookies.size, 0, 'no session from a reset');
  assert.equal((await c.get('/api/vms')).status, 401, 'old session ended');
  assert.equal((await login('reset@example.com', OLD)).status, 401);
  assert.equal((await login('reset@example.com', NEW)).status, 200);

  assert.equal((await reset(token, 'yet-another-passphrase')).status, 400, 'used up');
  assert.deepEqual((await check(token)).json, { valid: false, reason: 'invalid' });
  await waitFor(() => mailsTo('reset@example.com').some((m) => /was changed/.test(m.subject)), { what: 'notice' });

  const log = sql('SELECT action, detail FROM audit_log WHERE user_id = ?', c.userId);
  assert.ok(log.some((x) => x.action === 'password_reset'));
  for (const secret of [token, NEW]) {
    assert.equal(stack.logs().includes(secret), false, 'not in the server log');
    assert.equal(JSON.stringify(log).includes(secret), false, 'not in the activity log');
  }
});

test('unknown addresses, administrators and SSO-only accounts get the same answer and no email', async () => {
  const sso = await stack.customerWith('sso@example.com');
  sql('UPDATE users SET password_set = 0 WHERE id = ?', sso.userId);
  await stack.customerWith('known@example.com');
  const known = await forgot('known@example.com');
  const before = stack.smtp.messages.length;
  for (const email of ['nobody@example.com', ADMIN.email, 'sso@example.com', 'not an address']) {
    const r = await forgot(email);
    assert.equal(r.status, known.status);
    assert.equal(r.text, known.text);
  }
  await waitFor(() => mailsTo('known@example.com').length === 1, { what: 'the known address' });
  await sleep(500);
  assert.ok(stack.smtp.messages.length <= before + 1);
  for (const email of ['nobody@example.com', ADMIN.email, 'sso@example.com']) assert.equal(mailsTo(email).length, 0);
});

test('a new request replaces the previous link', async () => {
  await stack.customerWith('twice@example.com');
  const first = await linkFor('twice@example.com');
  const second = await linkFor('twice@example.com');
  assert.equal((await reset(first)).status, 400);
  assert.equal((await reset(second)).status, 200);
});

test('expired links are refused and cleared away', async () => {
  const c = await stack.customerWith('late@example.com');
  const token = await linkFor('late@example.com');
  sql("UPDATE users SET reset_expires = '2000-01-01T00:00:00.000Z' WHERE id = ?", c.userId);
  assert.deepEqual((await check(token)).json, { valid: false, reason: 'expired' });
  const r = await reset(token);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /expired/);
  assert.equal((await login('late@example.com', OLD)).status, 200);
  await forgot('nobody-else@example.com');
  await waitFor(() => sql('SELECT reset_token_hash FROM users WHERE id = ?', c.userId)[0].reset_token_hash === null, { what: 'cleanup' });
});

test('invalid tokens and weak passwords are refused; the link survives a weak password', async () => {
  await stack.customerWith('weak@example.com');
  assert.equal((await reset('x'.repeat(43))).status, 400);
  assert.equal((await reset('short')).status, 400);
  assert.equal((await reset('../'.repeat(15))).status, 400);
  const token = await linkFor('weak@example.com');
  for (const password of ['short', 'x'.repeat(201)]) assert.equal((await reset(token, password)).status, 400);
  assert.equal((await reset(token)).status, 200);
});

test('of several simultaneous attempts with one link, exactly one wins', async () => {
  await stack.customerWith('race@example.com');
  const token = await linkFor('race@example.com');
  const results = await Promise.all([1, 2, 3, 4, 5].map((i) => reset(token, `parallel-password-${i}`)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400, 400, 400, 400]);
  const winner = results.findIndex((r) => r.status === 200) + 1;
  assert.equal((await login('race@example.com', `parallel-password-${winner}`)).status, 200);
});

test('two-factor authentication and passkeys stay; signing in still needs the code', async () => {
  const c = await stack.customerWith('mfa@example.com');
  const key = (await c.post('/api/account/2fa/setup')).json.key;
  assert.equal((await c.post('/api/account/2fa/activate', { code: totp(key) })).status, 200);
  sql("INSERT INTO passkeys (id, user_id, rp_id, public_key, name) VALUES ('k1', ?, 'localhost', 'x', 'Laptop')", c.userId);

  assert.equal((await reset(await linkFor('mfa@example.com'))).status, 200);
  const s = visitor();
  assert.deepEqual((await s.post('/api/auth/login', { email: 'mfa@example.com', password: NEW })).json, { twoFactor: 'verify' });
  assert.equal((await s.get('/api/vms')).status, 401);
  assert.equal(sql('SELECT totp_enabled FROM users WHERE id = ?', c.userId)[0].totp_enabled, 1);
  assert.equal(sql('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?', c.userId)[0].n, 1);
});

test("an administrator's password change cancels an outstanding link", async () => {
  const c = await stack.customerWith('helped@example.com');
  const token = await linkFor('helped@example.com');
  assert.equal((await admin.patch(`/api/admin/users/${c.userId}`, { password: 'set-by-the-admin-1' })).status, 200);
  assert.equal((await reset(token)).status, 400);
});

test('at most three emails per account and hour, from any address', async () => {
  await stack.customerWith('flooded@example.com');
  for (let i = 0; i < 5; i++) assert.equal((await forgot('Flooded@Example.com')).status, 202, 'the answer never changes');
  await waitFor(() => mailsTo('flooded@example.com').length === 3, { what: 'three emails' });
  await sleep(500);
  assert.equal(mailsTo('flooded@example.com').length, 3);
});

test('requests are limited per client address', async () => {
  const s = visitor();
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await forgot(`x${i}@example.com`, s)).status);
  assert.deepEqual(codes, [202, 202, 202, 202, 202, 429]);
});

test('a failing mail server changes nothing for the visitor and is logged', async () => {
  const c = await stack.customerWith('unlucky@example.com');
  await admin.put('/api/admin/settings/email', mailSettings({ password: 'wrong' }));
  try {
    assert.equal((await forgot('unlucky@example.com')).status, 202);
    await waitFor(() => sql("SELECT 1 FROM audit_log WHERE user_id = ? AND action = 'password_reset_email_failed'", c.userId).length,
      { what: 'the failure in the activity log' });
    assert.equal((await login('unlucky@example.com', OLD)).status, 200);
  } finally {
    await admin.put('/api/admin/settings/email', mailSettings());
  }
});

test('the admin interface has no reset endpoints', async () => {
  assert.equal((await stack.admin().post('/api/password/forgot', { email: ADMIN.email })).status, 404);
  assert.equal((await stack.admin().get('/api/auth/options')).json.passwordReset, false);
});

test('switched off together with password sign-in', async () => {
  const sso = await startStack({
    env: {
      PASSWORD_LOGIN_CUSTOMER: 'false', OIDC_ENABLED: 'true', OIDC_ISSUER: 'https://id.example.com', OIDC_CLIENT_ID: 'panel',
      PANEL_PUBLIC_URL: PANEL, ADMIN_PUBLIC_URL: 'http://localhost:3001',
    },
  });
  try {
    assert.equal((await sso.customer().get('/api/auth/options')).json.passwordReset, false);
    assert.equal((await sso.customer().post('/api/password/forgot', { email: ADMIN.email })).status, 503);
  } finally {
    await sso.stop();
  }
});
