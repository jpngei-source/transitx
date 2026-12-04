# 0007: Sign-in codes by email or SMS, independent of any provider

Date: 2026-12-04. Status: accepted.

## Context

Sign-in used Supabase's phone OTP with a Send SMS hook written for one company (Africa's Talking).
No company was connected, so only the test number could sign in. The owner asked for email and SMS
codes, Ping Africa as the first SMS company subject to testing, the freedom to change or add
companies without touching sign-in, a fallback when a company fails, limits against abuse, a record
of deliveries and attempts, and the lowest reasonable SMS cost.

Supabase's own verify endpoint does not cap wrong guesses per code, and its hooks send whatever
Supabase decides to send. Owning the code closes both gaps.

## Decisions

1. **TransitX owns the code.** `otp-request` makes a uniformly random 6-digit code, stores only an
   HMAC of it (bound to the channel and destination, keyed by `OTP_HASH_SECRET`) and sends it.
   `otp-verify` checks it in the database. A newer code replaces older ones; a code works once.
2. **Accounts belong to the phone number or email, not to a provider.** After a right code the
   server finds the Supabase Auth user with that verified phone or email (`auth_user_for_contact`),
   or creates one, and returns a normal Supabase session. Changing SMS or email company never
   touches `auth.users`, profiles or anything linked to them.
3. **Providers are adapters chosen by name.** `otp_settings` names the SMS company, an optional
   SMS fallback and the email company; keys stay in Edge Function secrets. Adapters exist for Ping
   Africa, Africa's Talking, any JSON HTTP API configured by secrets, Brevo and Resend, plus a log
   adapter that works only when `OTP_ALLOW_LOG_PROVIDER=true`.
4. **The fallback never doubles the cost.** It is tried only if the first company did not accept
   the message and the failure is one another company could fix (network, 5xx, rate limit, no
   credit, bad key). A refused number is not retried elsewhere.
5. **Cheap by default.** At launch only email codes are switched on; the app shows SMS as "Coming
   soon" (it asks `otp_channels()`), and an administrator switches SMS on from the admin site when the
   SMS company is ready, with no app update. The app offers email first (free at our volumes); SMS is one short
   GSM-7 message, only to Kenyan mobile numbers (2547…, 2541…), which also blocks SMS-pumping fraud.
6. **Limits in the database, before anything is sent.** Defaults: code lasts 5 minutes; 60 seconds
   before a new one; 5 per hour and 10 per day per destination; 20 per hour per network address;
   5 tries per code, then a 30-minute lock. The owner and administrators change them on the admin
   site (two-factor sign-in required); every change is audited with before and after values.
7. **Everything is recorded, nothing secret is readable.** Each send attempt (company, try, status,
   message id, cost, error) is in `otp_deliveries`, updated by signed delivery reports. Each check is
   in `otp_verification_attempts`. Codes and attempts are not readable through the API; administrators
   see delivery totals and recent sends without phone numbers or emails. `purge_old_otp()` removes
   rows older than 30 days; it is to be run daily once scheduled jobs are set up.

## Consequences

- The functions run with JWT checks off and use the service-role key, so they validate all input
  themselves and never return provider errors or codes to the caller.
- Signing in mints a session by setting a random password for a moment and replacing it straight
  after. Accounts have no usable password, which is intended: codes are the only way in.
- All sign-ins reach Supabase Auth from the function, so the project's sign-in rate limit must be
  raised; TransitX's own per-person and per-address limits come first.
- Supabase's Send SMS hook stays a no-op, so its `/otp` endpoint sends nothing.
- Error messages from the server are in English; the app's own labels are in English and Swahili.
