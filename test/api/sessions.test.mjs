// Upgrading an existing database, and revoking sessions through session_version
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { startStack, ADMIN } from '../support/stack.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pve-panel-upgrade-'));
const dbPath = path.join(dir, 'panel.db');
let stack;

// A database as an older version left it: no session_version, password_set = 1 everywhere.
before(async () => {
  const old = new DatabaseSync(dbPath);
  old.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      password_set INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY, user_id INTEGER, vmid INTEGER, action TEXT NOT NULL, detail TEXT, ip TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const add = old.prepare('INSERT INTO users (id, email, password_hash, is_admin) VALUES (?, ?, ?, ?)');
  add.run(1, ADMIN.email, bcrypt.hashSync(ADMIN.password, 4), 1);
  add.run(2, 'sso@example.com', 'x', 0);
  add.run(3, 'sso-then-reset@example.com', 'x', 0);
  const log = old.prepare('INSERT INTO audit_log (user_id, action, detail) VALUES (?, ?, ?)');
  log.run(2, 'sso_account_created', JSON.stringify({ email: 'sso@example.com' }));
  log.run(3, 'sso_account_created', JSON.stringify({ email: 'sso-then-reset@example.com' }));
  log.run(1, 'admin_password_reset', JSON.stringify({ email: 'sso-then-reset@example.com' }));
  old.close();
  stack = await startStack({ env: { DB_PATH: dbPath } });
});
after(async () => {
  await stack?.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

const query = (sql, ...args) => {
  const db = new DatabaseSync(dbPath);
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};

// A token shaped like the ones issued before the upgrade (HS256, no "sv")
function oldToken(claims) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ ...claims, iat, exp: iat + 3600 })}`;
  return `${body}.${crypto.createHmac('sha256', 'test-secret-test-secret-test-secret').update(body).digest('base64url')}`;
}

test('upgrade keeps accounts and marks SSO-created ones as having no password', () => {
  const rows = query('SELECT id, password_set, session_version FROM users ORDER BY id').map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { id: 1, password_set: 1, session_version: 0 },
    { id: 2, password_set: 0, session_version: 0 },
    { id: 3, password_set: 1, session_version: 0 },
  ]);
});

test('sessions from before the upgrade stay valid until the version is raised', async () => {
  const s = stack.customer();
  s.cookies.set('panel_session', oldToken({ sub: 1, scope: 'customer' }));
  assert.equal((await s.get('/api/auth/me')).status, 200);
  const fresh = await stack.adminSession();
  query('UPDATE users SET session_version = 1 WHERE id = 1');
  assert.equal((await s.get('/api/auth/me')).status, 401);
  assert.equal((await fresh.get('/api/auth/me')).status, 401);
  assert.equal((await (await stack.adminSession()).get('/api/auth/me')).status, 200, 'a new sign-in works');
});

test('upgrade adds the password reset columns and leaves them empty', () => {
  const rows = query('SELECT reset_token_hash, reset_expires FROM users');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.reset_token_hash === null && r.reset_expires === null));
});
