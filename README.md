# TransitX

A transport marketplace for ride sharing, public transport, on-demand rides and cargo with return-load matching. Kenya first, built for other countries.

Proprietary software. All rights reserved (see `LICENSE`).

The full implementation plan is in the project's TransitX Implementation Plan document.

## Repository layout (target)

| Path | Contents |
| --- | --- |
| `apps/mobile` | Expo / React Native app (Phase 1) |
| `apps/admin` | Next.js admin website (Phase 1) |
| `packages/core`, `packages/ui` | Shared logic and design system (Phase 1) |
| `supabase/migrations` | Versioned database migrations |
| `supabase/functions` | Edge Functions (server logic) |
| `docs/decisions` | Architecture decision records |
| `tests` | Automated tests |

## What exists today

**Identity, progressive verification and owner control** (`supabase/migrations/20261202000200_identity_and_verification.sql`, `...0300_verification_storage.sql`): profiles created at sign-up, roles, emergency contacts, per-capability verification with Kenya's initial document list, reviewer decisions, trust badge, a single protected platform owner, and an append-only audit log. See `docs/decisions/0002-progressive-verification-and-owner-control.md`.

**Mobile app foundation** (`apps/mobile`, Expo SDK 58 with Expo Router): four tabs (Home, Trips, Inbox, Account), Travel and Drive & Earn modes, phone-number sign-up with SMS code and name, trust badge, Verification centre reading live requirements, English and Kiswahili, light and dark themes. Services not yet built are shown as "Coming soon" and cannot be tapped. In the Verification centre, users add each required document by photo or file (JPG, PNG, HEIC or PDF, up to 10 MB), enter expiry dates where the document has one, and submit for review. Files go to the private `verification-documents` bucket under the user's own folder. Run it with `cd apps/mobile && npm install && npx expo start` after copying `.env.example` to `.env.local` and filling in the Supabase URL and publishable key. Check it with `npm run typecheck`.

**Admin website** (`apps/admin`, Next.js 16, static export): sign-in with email, password and an authenticator-app code; a verification queue with each submission's documents (shown through 10-minute signed links), approve with a validity date or reject with a reason; the append-only audit log; and, for the platform owner only, adding and removing administrators. Administrator powers only count in a two-factor session: the database ignores admin roles otherwise (`supabase/migrations/20261204000400_admin_requires_mfa.sql`), so a stolen password is not enough. Run it with `cd apps/admin && npm install && npm run dev` after copying `.env.example` to `.env.local`. `npm run build` produces a static site in `apps/admin/out` that can be hosted anywhere.

**Ride sharing database** (`supabase/migrations/20261204000500_ride_sharing.sql`): vehicles, journeys with PostGIS routes, seat requests that the driver accepts or declines, and the matching engine behind search. Seats cannot be oversold, a driver or car cannot be on two journeys at once, requests are idempotent, and only drivers with valid identity and driver verification appear. Passengers pay the driver directly for now. See `docs/decisions/0004-ride-sharing-bookings-and-matching.md`.

**Drive & Earn** (`apps/mobile/src/app/drive`, `src/components/DriveHome.tsx`): drivers see their identity and driver checks until both are approved, then add a vehicle, offer a journey (from, to and towns passed through, picked from the `places` list in `supabase/migrations/20261204000600_places.sql`; day and time in Kenya time; seats; a contribution inside the suggested range), and answer seat requests. Reviewers see the person's vehicles beside their documents in the admin site.

**Travel: finding and requesting a ride** (`apps/mobile/src/app/travel`, Trips tab): passengers search by from, to, day, part of the day and seats; results come from `search_journeys`, best match first, and can be sorted by price or time; the ride page shows the driver, car and notes, and sends a seat request that is safe to retry. Trips lists the person's requests and bookings with their status, and the journeys they drive. The plate and the driver's number appear once the driver confirms.

**Inbox and chat** (`supabase/migrations/20261204000700_inbox_and_chat.sql`, Inbox tab, `apps/mobile/src/app/chat`): the database writes a notification whenever a booking is requested, answered, expires or is cancelled, and when a message arrives; the app shows them in the reader's language with an unread count on the Inbox tab. Each booking has a chat that only its passenger and driver can read, open while the booking is live, with new messages arriving through Supabase Realtime. Phone push notifications come later.

**Trip safety** (`supabase/migrations/20261204000800_trip_safety.sql`, `apps/mobile/src/app/safety`, `rate`, `trip`, admin "Safety alerts"): the driver starts a journey (from an hour before departure) and ends it. Anyone on a live trip can share it as a private link showing route, times, driver, car and plate but no phone numbers; the link expires 12 hours after the planned arrival and can be turned off. The SOS screen calls 999 or 112 and texts the person's emergency contacts (up to three) from their own phone, and every SOS press alerts the safety team in the admin site, where alerts are called back and closed with a note (both audited). After a trip each side rates the other once within 14 days; averages appear only after three ratings. Not yet: live GPS on shared links, and a hosted web address for shared links (`EXPO_PUBLIC_WEB_URL`); until then a share sends the trip details as text.

**On-demand rides: taxi, boda boda and tuk-tuk** (`supabase/migrations/20261204000900_on_demand_rides.sql`, `apps/mobile/src/app/ride`, `drive/online.tsx`, admin "Fares"): a passenger picks a pickup (their phone's location or a place) and drop-off, sees a fixed fare and the number of drivers nearby for each type, and requests one. Drivers with the checks for paying passengers go online from wherever they are, see requests near them, accept one, and move it through arrived, on board and completed; the passenger follows each step live. Requests reach the nearest free drivers first and widen every minute for three minutes. Phone numbers and the plate appear only after a driver accepts. SOS, sharing and ratings work for rides as for journeys. Fares are set by the owner on the admin site. Not yet: alerts for drivers whose app is closed (needs an Expo account), road routing and a live map. See `docs/decisions/0006-on-demand-rides.md`.

**Making yourself the platform owner** is a one-time step run in the Supabase dashboard's SQL Editor: `supabase/scripts/set-platform-owner.sql`. The app and admin site can never set or change the owner.


**M-Pesa Daraja STK Push, sandbox only.**

- `supabase/functions/_shared/payments/types.ts`: the `PaymentProvider` interface every gateway implements.
- `supabase/functions/_shared/payments/mpesa-daraja.ts`: the Daraja adapter (OAuth token, STK Push, status query, callback parsing, phone normalisation).
- `supabase/functions/mpesa-stk-push`: starts a payment for the signed-in user. It refuses to run outside sandbox.
- `supabase/functions/mpesa-callback`: receives Safaricom's result, confirms it with Safaricom, and updates only pending payments.
- `supabase/functions/mpesa-reconcile`: re-checks the signed-in user's payments still pending (for example when the confirmation query was rate limited) and settles them. Daraja requests that get HTTP 429 are retried after 2, 4 and 8 seconds.
- `supabase/migrations/20261202000100_payment_intents.sql`: the payments table with row-level security.

Run the tests (Node 22.18 or later). Database tests run the real migrations in PGlite (PostgreSQL in WebAssembly) with a small stand-in for Supabase Auth:

```
npm install
npm test
```

## Phone sign-in codes (SMS)

Sign-in codes are sent by `supabase/functions/send-sms`, a Supabase Auth "Send SMS" HTTP hook that delivers them through Africa's Talking. It checks the hook's signature (Standard Webhooks), sends the code to the number in +254 form and never logs the code. Setup:

1. Create an Africa's Talking account and app, top up SMS credit, and (optionally) register a sender ID such as `TRANSITX`.
2. `supabase functions deploy send-sms --no-verify-jwt`.
3. Dashboard: Authentication > Auth Hooks > Send SMS > HTTPS, URL `https://<project-ref>.supabase.co/functions/v1/send-sms`; generate the secret.
4. Set the secrets `SEND_SMS_HOOK_SECRET`, `AT_USERNAME`, `AT_API_KEY` and optionally `AT_SENDER_ID` (see `.env.example`).

Until then, `supabase/migrations/20261204000100_dev_send_sms_hook.sql` provides a hook that sends nothing, for use with Supabase test phone numbers only. Before launch: remove the test numbers and drop `public.dev_send_sms_noop`.

## Secrets

All keys live in Supabase Edge Function secrets (see `.env.example` for the names). No secret is ever committed or shipped in an app. The `.env` files are git-ignored.

## Before live payments

1. A registered business M-Pesa paybill or till, with its Daraja production credentials and passkey. The owner's Buy Goods till is ready (store number 1516350, till 1480838): set `MPESA_SHORTCODE` to the store number and `MPESA_TILL_NUMBER` to the till number, and payments go out as Buy Goods. Still to do: Daraja "Go Live" for the store number to obtain production keys.
2. `mpesa-stk-push` changed to charge a booking's server-side amount rather than an amount sent by the app.
3. A scheduled reconciliation job that re-checks every user's payments still pending after a few minutes (`mpesa-reconcile` currently covers only the signed-in user, on request).
4. Owner approval to set `MPESA_ENV=production`.
