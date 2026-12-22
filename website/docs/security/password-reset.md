---
title: Forgotten passwords
sidebar_position: 3
---

With [email](../administration/email-invitations.md) set up, the customer sign-in
page offers **Forgot password?**. The customer enters their address and gets a
link to choose a new password.

- The link works once, for 30 minutes (`PASSWORD_RESET_MINUTES`). Asking again
  replaces it, and so does any other change of the password.
- Only a SHA-256 hash of the token is stored, and the link carries it after `#`,
  so it never appears in server logs.
- The page answers the same way for every address, so it can't be used to find
  out who has an account.
- Limits: 5 requests per address of the caller in 15 minutes, and 3 emails per
  account in an hour.
- Afterwards all sessions of the account have ended and the customer signs in as
  usual. **Two-factor authentication still applies** and passkeys stay as they are.
  They get an email saying the password was changed.

**Not offered to**

- **administrators**: whoever can read their mailbox would reach the admin
  interface. Another administrator resets the password in the admin interface;
- accounts without a panel password: single sign-on, or an invitation not yet
  accepted (resend the invitation instead);
- portals with `PASSWORD_LOGIN_CUSTOMER=false`.

The address in the link is the **panel address from the email settings**, never
taken from the request. Use `https` there.

Things to keep in mind: the reset is only as safe as the customer's mailbox. For
an account where 2FA is required but not yet set up, whoever resets the password
sets up the second step at the next sign-in.
