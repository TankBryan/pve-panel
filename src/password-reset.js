// "Forgot password?" (customer portal): a one-time link by email. The token is
// random (256 bit), only its SHA-256 hash is stored, it expires after
// PASSWORD_RESET_MINUTES and works once. As with invitations, the link carries
// it after "#", so it never reaches server logs or Referer headers.
//
// A reset changes the password and nothing else: two-factor authentication and
// passkeys stay, nobody is signed in, and all sessions end. Not offered to
// administrators (whoever reads their mailbox would get the admin interface)
// or to accounts without a panel password (single sign-on, open invitation).

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db, audit } from './db.js';
import { config } from './config.js';
import { emailConfigured, emailSettings, sendMail, passwordResetMessage, passwordChangedMessage } from './mail.js';
import { createThrottle } from './throttle.js';

// Emails per address and hour, whoever asks and from wherever.
const perAccount = createThrottle({ max: 3, windowMs: 60 * 60 * 1000 });

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const now = () => new Date().toISOString();
const refuse = (message) => Object.assign(new Error(message), { statusCode: 400, expose: true });
const eligible = (u) => !!u && !u.deleting && !u.is_admin && !!u.password_set;

export const resetAvailable = () => config.auth.password.customer && emailConfigured();

/** Sends a link if the address belongs to an eligible account; says nothing either way. */
export async function requestReset({ ip, log }, address) {
  const email = address.trim();
  if (!perAccount.hit(email.toLowerCase())) return;
  db.prepare('UPDATE users SET reset_token_hash = NULL, reset_expires = NULL WHERE reset_expires < ?').run(now());

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!eligible(user)) return;

  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.passwordReset.minutes * 60_000).toISOString();
  db.prepare('UPDATE users SET reset_token_hash = ?, reset_expires = ? WHERE id = ?').run(hash(token), expires, user.id);
  const actor = { account: user, ip };
  audit(actor, null, 'password_reset_requested');

  // The address comes from the email settings, never from the request.
  const link = `${emailSettings().panelUrl}/#reset=${token}`;
  try {
    await sendMail({ to: user.email, ...passwordResetMessage({ email: user.email, link, minutes: config.passwordReset.minutes }) });
  } catch (err) {
    audit(actor, null, 'password_reset_email_failed');
    log.warn({ userId: user.id, reason: err.message }, 'password reset email not sent');
  }
}

function findByToken(token) {
  const user = db.prepare('SELECT * FROM users WHERE reset_token_hash = ?').get(hash(token));
  if (!config.auth.password.customer || !eligible(user)) return null;
  return { user, expired: !user.reset_expires || user.reset_expires <= now() };
}

/** For the "choose a new password" page: is the link valid, and for whom? */
export function checkReset(token) {
  const r = findByToken(token);
  if (!r) return { valid: false, reason: 'invalid' };
  if (r.expired) return { valid: false, reason: 'expired' };
  return { valid: true, email: r.user.email };
}

const INVALID = 'This link is not valid. Ask for a new one.';
const EXPIRED = 'This link has expired. Ask for a new one.';

/** Sets the password, uses up the link and ends all sessions. */
export async function resetPassword(req, token, password) {
  const r = findByToken(token);
  if (!r) throw refuse(INVALID);
  if (r.expired) throw refuse(EXPIRED);
  const hashPw = await bcrypt.hash(password, 12);
  // One statement: of several requests with the same link, exactly one matches.
  const { changes } = db.prepare(`
    UPDATE users SET password_hash = ?, session_version = session_version + 1,
      reset_token_hash = NULL, reset_expires = NULL, invite_token_hash = NULL, invite_expires = NULL
    WHERE id = ? AND reset_token_hash = ? AND reset_expires > ?
      AND deleting = 0 AND is_admin = 0 AND password_set = 1`).run(hashPw, r.user.id, hash(token), now());
  if (!changes) throw refuse(INVALID);
  audit({ account: r.user, ip: req.ip }, null, 'password_reset');

  // The notice must not hold up, or undo, the reset.
  if (emailConfigured()) {
    sendMail({ to: r.user.email, ...passwordChangedMessage({ email: r.user.email }) })
      .catch((err) => req.log.warn({ userId: r.user.id, reason: err.message }, 'password change notice not sent'));
  }
  return { email: r.user.email };
}
