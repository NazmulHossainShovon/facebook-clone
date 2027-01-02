# Accounts: passwords and logins

Shared by every app in this repo (social app, PageBot, Flagpilot, Segment, dub …): one user account, one login.

## Change password (logged in)

* Page: **/account** ("Account & password" in the social app's avatar menu, "পাসওয়ার্ড বদলান" in the PageBot menu). It sends people who aren't logged in to the login page and back.
* `POST /api/users/change-password { currentPassword, newPassword }` checks the current password and saves the new one (bcrypt). It ends every login on every device: it raises the account's login version (`tokenVersion`, see "log out on all devices" in the PageBot README, G23). It answers with a fresh login (`token`) so this device stays logged in. Then it emails "Your password was changed".
* Google-only accounts (no password) get "You sign in with Google".
* Limit: 5 wrong current passwords per account per 15 minutes.

## Forgot password (logged out)

1. "Forgot your password?" on the login page opens **/forgot-password**. `POST /api/users/forgot-password { email }` always answers the same ("If an account uses this email, we have sent it a link…"), so it can't be used to find out who has an account.
   * Email/password account: a random 256-bit token. Only its sha256 is saved (`passwordResetTokenHash`, `passwordResetExpires`, both `select: false`), and it works for 30 minutes (`PASSWORD_RESET_MINUTES`). The email links to `FRONTEND_URL/reset-password?token=…`.
   * Google-only account: an email saying to use "Sign in with Google" instead.
   * Limits: 5 requests per network per hour (`PASSWORD_FORGOT_PER_IP_PER_HOUR`) and 3 per email per hour.
2. **/reset-password** reads the token once and removes it from the address bar. The page sends no Referer header (`referrer: no-referrer`), so the link isn't passed to another site. `POST /api/users/reset-password { token, newPassword }` claims the link in one database step, so it works once. It saves the password, ends every login and emails "Your password was changed". The browser then goes to `/login?reset=1`, which says "Password changed. Please sign in with your new password."
   * Limit: 10 tries per network per hour (`PASSWORD_RESET_PER_IP_PER_HOUR`).

## Password rules and login limits

* New passwords (signup, change, reset): at least 8 characters (`MIN_PASSWORD_LENGTH`, backend `userRouter.ts` and frontend `app/lib/passwords.ts`). Older, shorter passwords still log in.
* Login: 10 wrong tries per email and network per 15 minutes (`SIGNIN_TRIES_PER_15_MIN`). Right logins don't count, and other accounts on the same network aren't blocked.
* Every limit is counted in Redis, so all servers share it. Behind a proxy, set `TRUST_PROXY` so the real address is used.

## Email and local testing

* Emails go through AhaSend (`backend/src/utils/email.ts`). Without `AHASEND_*` they are skipped with a log line.
* Emails to made-up test addresses (`@example.com/.org/.net`, `.test`, `.invalid`, `.localhost`) are never sent.
* Outside production, the reset link is also printed in the backend log (`[dev] password reset link for …`), so the flow can be tested without a mailbox.

## Tests and checks (2027-01-02)

* `backend/src/tests/accounts.test.ts` (13 tests): wrong or short passwords, change ends other logins and keeps this one, Google-only accounts, the 5-wrong-tries limit, same answer for unknown emails, one-time and 30-minute links, the made-up link, email and network limits, the login limit, 8-character signups, and the reset token never appearing in a login or profile answer. Full backend suite: 399/399.
* Clicked through in the browser: login → "Forgot your password?" → request page → confirmation. In the backend log, the email to the test address was skipped and the link printed. On the reset page, the token was removed from the address; a mismatched repeat was caught in the browser; a made-up link showed "expired or already used" with "Ask for a new link". On /account, a mismatched repeat was caught with no request sent. `/login?reset=1` shows its note. The PageBot menu link is there. Not clicked: saving a new password (that path is covered by the backend tests), so the test didn't log out the real account in the browser.
* Fixed on the way: the login page's notes (`?error=authentication_failed`, now also `?reset=1`) re-showed themselves on every render, an endless loop that crashed the page. They are now read once.
