// The "Password" card on the account page.

import { api, esc, toast, fail } from '/shared/ui.js';

export async function renderPassword(container, { email }) {
  let state;
  try { state = await api('/api/account/password'); } catch (err) { container.innerHTML = ''; return fail(err); }
  // Password sign-in is switched off: there is nothing to manage.
  if (state.reason === 'disabled') { container.innerHTML = ''; return; }

  if (!state.available) {
    container.innerHTML = `
      <section class="security-card password-card">
        <div>
          <h2 class="twofa-title">Password</h2>
          <p class="muted">You sign in with single sign-on, so there is no panel password to change.
            Manage your password with your identity provider.</p>
        </div>
      </section>`;
    return;
  }

  container.innerHTML = `
    <section class="security-card password-card">
      <div>
        <h2 class="twofa-title">Password</h2>
        <p class="muted">Changing it signs you out everywhere else.</p>
        <form class="twofa password-form" novalidate>
          <input type="email" name="username" value="${esc(email)}" autocomplete="username" hidden>
          <label>Current password
            <input name="current" type="password" required maxlength="200" autocomplete="current-password">
          </label>
          <label>New password
            <input name="password" type="password" required minlength="12" maxlength="200" autocomplete="new-password">
            <span class="hint">At least 12 characters. A passphrase of several words works well.</span>
          </label>
          <label>Repeat the new password
            <input name="password2" type="password" required minlength="12" maxlength="200" autocomplete="new-password">
          </label>
          <p class="form-error" role="alert"></p>
          <button class="btn primary">Change password</button>
        </form>
      </div>
    </section>`;

  const form = container.querySelector('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = form.querySelector('.form-error');
    err.textContent = '';
    if (!form.reportValidity()) return;
    if (form.password.value !== form.password2.value) {
      err.textContent = "The two new passwords don't match.";
      return;
    }
    const button = form.querySelector('.btn.primary');
    button.disabled = true;
    button.textContent = 'Changing…';
    try {
      await api('/api/account/password', {
        method: 'POST', body: { currentPassword: form.current.value, newPassword: form.password.value },
      });
      form.reset();
      toast('Your password was changed.');
    } catch (ex) {
      err.textContent = ex.message;
    }
    button.disabled = false;
    button.textContent = 'Change password';
  };
}
