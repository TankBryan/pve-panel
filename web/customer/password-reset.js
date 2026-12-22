// The sign-in box screens for a forgotten password: asking for a link, and
// choosing a new password after following it.

import { api, esc, toast } from '/shared/ui.js';

/** Runs `send` from a submit handler, with the button busy and errors shown. */
async function submit(form, busyText, send) {
  const error = form.querySelector('.form-error');
  const button = form.querySelector('.btn.primary');
  const label = button.textContent;
  error.textContent = '';
  button.disabled = true;
  button.textContent = busyText;
  try {
    await send();
  } catch (err) {
    error.textContent = err.message;
    button.disabled = false;
    button.textContent = label;
  }
}

function message(box, { title, text, onBack }) {
  box.innerHTML = `
    <div class="twofa">
      <h2 class="twofa-title">${esc(title)}</h2>
      <p class="muted">${esc(text)}</p>
      <button type="button" class="btn primary wide" data-back>Go to sign-in</button>
    </div>`;
  box.querySelector('[data-back]').onclick = () => onBack();
}

export function showForgotPassword(box, { email, onBack }) {
  box.innerHTML = `
    <form class="twofa" id="forgot-form" novalidate>
      <h2 class="twofa-title">Forgot your password?</h2>
      <p class="muted">Enter your email address and we'll send you a link to choose a new password.</p>
      <label>Email
        <input name="email" type="email" required maxlength="254" autocomplete="username" value="${esc(email)}">
      </label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary wide">Send link</button>
      <button type="button" class="link-btn" data-back>Back to sign-in</button>
    </form>`;
  const form = box.querySelector('form');
  form.email.focus();
  form.querySelector('[data-back]').onclick = () => onBack();
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    submit(form, 'Sending…', async () => {
      await api('/api/password/forgot', { method: 'POST', body: { email: form.email.value } });
      message(box, {
        title: 'Check your email',
        text: "If there's an account with a password for this address, a link is on its way. "
          + "It works for a short time only. Nothing arrived? Check the spam folder or contact your provider.",
        onBack,
      });
    });
  };
}

/** `onDone(email)` after success, `onDone()` when the user gives up. */
export async function showPasswordReset(box, { token, onDone }) {
  box.innerHTML = '<p class="muted">Checking your link…</p>';
  let check;
  try {
    check = await api('/api/password/reset/check', { method: 'POST', body: { token } });
  } catch (err) {
    message(box, { title: "The link couldn't be checked", text: `${err.message} Open the link from the email again later.`, onBack: () => onDone() });
    return;
  }
  if (!check.valid) {
    message(box, {
      title: check.reason === 'expired' ? 'This link has expired' : 'This link is not valid',
      text: 'It may have been used already or replaced by a newer one. Ask for a new link with "Forgot password?" on the sign-in page.',
      onBack: () => onDone(),
    });
    return;
  }

  box.innerHTML = `
    <form class="twofa" id="reset-form" novalidate>
      <h2 class="twofa-title">Choose a new password</h2>
      <p class="muted">For <strong>${esc(check.email)}</strong>.</p>
      <input type="email" name="username" value="${esc(check.email)}" autocomplete="username" hidden>
      <label>New password
        <input name="password" type="password" required minlength="12" maxlength="200" autocomplete="new-password">
        <span class="hint">At least 12 characters. A passphrase of several words works well.</span>
      </label>
      <label>Repeat the password
        <input name="password2" type="password" required minlength="12" maxlength="200" autocomplete="new-password">
      </label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary wide">Set new password</button>
    </form>`;
  const form = box.querySelector('form');
  form.password.focus();
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    if (form.password.value !== form.password2.value) {
      form.querySelector('.form-error').textContent = "The two passwords don't match.";
      return;
    }
    submit(form, 'Saving…', async () => {
      const r = await api('/api/password/reset', { method: 'POST', body: { token, password: form.password.value } });
      await onDone(r.email);
      toast('Your password is changed. Sign in now.');
    });
  };
}
