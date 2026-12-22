// Self-service password change (customer portal). The current password is
// required; every other session of the account is signed out.

import bcrypt from 'bcryptjs';
import { db, audit } from './db.js';
import { config } from './config.js';
import { createThrottle } from './throttle.js';

// The same policy as invitations and the admin interface.
export const NEW_PASSWORD = { type: 'string', minLength: 12, maxLength: 200 };

// Wrong current passwords per account, so a stolen session can't be used to guess it.
const attempts = createThrottle({ max: 5, windowMs: 15 * 60 * 1000 });

const findUser = db.prepare('SELECT id, password_hash, password_set, session_version FROM users WHERE id = ?');

const refuse = (statusCode, message) => Object.assign(new Error(message), { statusCode, expose: true });

/** Whether this account has a panel password it can change, and if not, why. */
export function passwordState(user) {
  if (!config.auth.password.customer) return { available: false, reason: 'disabled' };
  if (!user.password_set) return { available: false, reason: 'sso' };
  return { available: true, reason: null };
}

/**
 * Sets a new password and revokes all sessions. Returns the account's new
 * session version, for the caller to re-issue its own session.
 */
export async function changePassword(req, currentPassword, newPassword) {
  const user = findUser.get(req.account.id);
  if (!passwordState(user).available) throw refuse(403, 'This account has no panel password to change');
  if (!attempts.hit(user.id)) throw refuse(429, 'Too many attempts. Wait 15 minutes and try again.');

  if (!await bcrypt.compare(currentPassword, user.password_hash)) {
    audit(req, null, 'password_change_failed');
    // 403, not 401: the session is fine, only this input is wrong.
    throw refuse(403, 'Your current password is not correct');
  }
  attempts.clear(user.id);
  if (newPassword === currentPassword) throw refuse(400, 'Choose a password that differs from your current one');

  const hash = await bcrypt.hash(newPassword, 12);
  // Only if nothing changed meanwhile (another change, an admin reset, …).
  const updated = db.prepare(`
    UPDATE users SET password_hash = ?, session_version = session_version + 1,
      invite_token_hash = NULL, invite_expires = NULL
    WHERE id = ? AND password_hash = ? AND session_version = ?
    RETURNING session_version`).get(hash, user.id, user.password_hash, user.session_version);
  if (!updated) throw refuse(409, 'Your account changed in the meantime. Sign in again and retry.');
  audit(req, null, 'password_changed');
  return updated.session_version;
}
