# Mobile sign-in screens: verify email, forgot password, resend code (#346)

The operator app's `verify-email`, `verify-code` and `forgot-password` screens
call the real APIs. There is one flow: the web forms and the JSON routes share
`apps/app/app/utils/auth/account-emails.server.tsx` (`startSignup`,
`startPasswordReset`), so there is one template per email and one rule about
what an address reveals.

| Screen                    | API                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| verify-code, verify-email | `POST /api/auth/verify` (a wrong, expired or never-requested code answers `invalid_code` / `code_expired`; nothing is verified) |
| forgot-password           | `POST /api/auth/forgot-password` (the web reset email: link and code)                                                           |
| resend                    | `POST /api/auth/resend-code` (`type: onboarding                                                                                 | reset-password`) |
| first sign-up step        | `POST /api/auth/signup` (now sends the code email, as the web form does)                                                        |

- **No account enumeration.** Sign-up, forgot-password and resend answer exactly
  the same for an address with an account and one without; an address that
  already has an account is sent a plain notice instead of a sign-up code, and
  an unknown address gets no reset email. The limits never depend on the
  account.
- **Rate limits.** Resend is once a minute per address and kind (ten an hour per
  client address); forgot-password also shares the web form's three an hour. The
  mobile button waits 60 seconds after every send.
- **Offline** reads "You're offline..." (a status 0 / network error), distinct
  from a wrong code, an expired code and "too many tries".
- A failed code check **throws** (`verifyCode`, and `AuthContext.verify`): a
  screen can only move on after a real success.
- The reset email's link opens the web reset flow; the code also verifies
  through the verify route.
