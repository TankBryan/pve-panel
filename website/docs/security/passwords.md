---
title: Passwords
sidebar_position: 2
---

Passwords have at least 12 characters and are stored as bcrypt hashes. bcrypt
reads only the first 72 bytes of a password.

## Changing your password

Customers change it under **Account** (the email at the bottom of the sidebar),
with their current password. Afterwards:

- every other session of the account ends, in the customer panel and in the admin
  interface; the browser used for the change stays signed in;
- an unused invitation link for the account stops working;
- two-factor authentication and passkeys stay as they are. If you suspect someone
  had access, also check the list of passkeys.

Five wrong current passwords block further attempts for 15 minutes. Changes and
failed attempts appear in the activity log.

Accounts created by single sign-on have no panel password and see a note instead.
With `PASSWORD_LOGIN_CUSTOMER=false` the section is hidden.

A browser console that is already open stays connected until it is closed.
