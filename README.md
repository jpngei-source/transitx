# Sojona

A transport marketplace for ride sharing, public transport, on-demand rides and cargo with return-load matching. Kenya first, built for other countries.

Proprietary software. All rights reserved (see `LICENSE`).

The full implementation plan is in the project's Sojona Implementation Plan document.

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


**M-Pesa Daraja STK Push, for wallet top-ups.** Sandbox until the owner sets `MPESA_ENV=production`.

- `supabase/functions/_shared/payments/types.ts`: the `PaymentProvider` interface every gateway implements.
- `supabase/functions/_shared/payments/mpesa-daraja.ts`: the Daraja adapter (OAuth token, STK Push, status query, callback parsing, phone normalisation).
- `supabase/functions/mpesa-stk-push`: tops up the signed-in user's wallet (KSh 10 to 1,000, limits in `fee_settings`). The wallet is credited only after Safaricom confirms the payment, exactly once.
- `supabase/functions/mpesa-callback`: receives Safaricom's result, confirms it with Safaricom, and updates only pending payments.
- `supabase/functions/mpesa-reconcile`: re-checks the signed-in user's payments still pending (for example when the confirmation query was rate limited) and settles them. Daraja requests that get HTTP 429 are retried after 2, 4 and 8 seconds.
- `supabase/migrations/20261202000100_payment_intents.sql`: the payments table with row-level security.

Run the tests (Node 22.18 or later). Database tests run the real migrations in PGlite (PostgreSQL in WebAssembly) with a small stand-in for Supabase Auth:

```
npm install
npm test
```

## Sign-in codes (email and SMS)

People sign up and sign in with a 6-digit code sent by email or SMS. At launch only email is on; the app shows SMS as "Coming soon" until an administrator ticks "Codes by SMS" on the admin site. Sojona makes, stores (as a hash) and checks the code itself, so no SMS or email company is built into sign-in. See [ADR 0007](docs/decisions/0007-provider-independent-sign-in-codes.md).

- `supabase/functions/otp-request`: checks the limits, sends the code through the company named in `otp_settings`, and tries the SMS fallback only if the first company did not take the message.
- `supabase/functions/otp-verify`: checks the code (5 tries, 5-minute expiry, 30-minute lock) and returns a session for the account that owns that phone number or email, creating it on first sign-in.
- `supabase/functions/otp-webhook`: Ping Africa delivery reports (signed), shown on the admin site.
- `supabase/functions/_shared/otp/providers.ts`: one adapter per company (Ping Africa, Africa's Talking, any JSON HTTP API, Brevo, Resend). Adding a company means adding one adapter.
- Admin site, **Sign-in codes** page: choose the SMS company, fallback and email company, switch channels on or off, set limits, and see sends, failures and deliveries. Owner and administrators only; every change is audited.

Setup (the owner creates the accounts and enters every key):

1. Create a Ping Africa account, top up, and copy the API token. Optionally create a Brevo account (email) and verify the sender address, and an Africa's Talking account as the SMS fallback.
2. Set the secrets listed in `.env.example` under "Sign-in codes" with `supabase secrets set` (at least `OTP_HASH_SECRET`, the SMS company's key, and the email company's key and `OTP_EMAIL_FROM`).
3. `supabase db push`, then deploy with JWT checks off (the app calls them before anyone is signed in):
   `supabase functions deploy otp-request --no-verify-jwt`, the same for `otp-verify` and `otp-webhook`.
4. In Ping Africa, register the webhook `https://<project-ref>.supabase.co/functions/v1/otp-webhook?provider=ping_africa` for `sms.sent`, `sms.delivered` and `sms.failed`, and save its secret as `PING_AFRICA_WEBHOOK_SECRET`.
5. Supabase dashboard, Authentication > Rate Limits: raise "Sign-ups and sign-ins" (all sign-ins now come from the function's address; Sojona applies its own per-person and per-address limits first). Keep the phone and email providers enabled.
6. On the admin site, Sign-in codes: confirm Ping Africa and the email company, then send yourself a code by each channel.

The Send SMS auth hook stays on the no-op (`public.dev_send_sms_noop`), so Supabase's own `/otp` endpoint never sends an SMS that Sojona did not decide to send. For testing before any company is set up: set `OTP_ALLOW_LOG_PROVIDER=true`, choose "Development only" on the admin page, and read the code in the function's log. Turn both off before launch.

## Wallet and connection fees

Sojona charges a small fixed fee from each side when a passenger and a driver link up (KSh 10; boda boda and tuk-tuk KSh 5). Fares go straight to the driver. The wallet holds fee credit only and can't be withdrawn. Fees start switched off; the owner switches them on from the admin site's **Fees & wallets** page, which also shows fee income, sets fees and top-up limits, and opens and corrects individual wallets (owner only, audited). See [ADR 0008](docs/decisions/0008-wallet-and-connection-fees.md).

Passengers can also **Get quotes**: nearby drivers send prices from their own rates (Drive & Earn > My prices), either side can counter (every offer is kept), and accepting locks the price, charges the fee and starts the ride. Chat before agreement hides phone numbers. Shared-ride passengers can offer a seat price within the cost-sharing range. See [ADR 0009](docs/decisions/0009-quotes-and-negotiation.md).

To keep link-ups on Sojona, the server watches for three patterns over 30 days: quick cancellations after a link-up, repeated haggling that ends without agreement, and attempts to share phone numbers in chat. People get two automatic warnings (Account > Account standing); after that a case opens on the admin site's **Account reviews** page, where only the owner or an administrator can restrict an account, and the person can appeal. **Fees & wallets** also shows income per day and finds any transaction by reference, M-Pesa receipt, phone or name. See [ADR 0010](docs/decisions/0010-abuse-checks-and-appeals.md).

**Cargo** (`supabase/migrations/20261204001500_cargo.sql`, `apps/mobile/src/app/cargo`, `drive/cargo.tsx`): a cargo owner describes the load, where it goes and when it's ready, and up to 10 transporters are told, starting with any who listed a return trip along that route. Transporters (pick-ups, vans, canters, lorries and trailers, with the "carry cargo for hire" checks) set a base and rates, quote from them, and either side can counter. Agreeing locks the price, charges the KSh 10 fee to each side and opens a job with both phone numbers and the plate; the transporter marks it collected, then delivered, and both rate each other. Requests stay open 24 hours. See [ADR 0011](docs/decisions/0011-cargo-quotes-and-return-loads.md).

**Matatu and bus** (`supabase/migrations/20261204001600_matatu_and_bus.sql`, `apps/mobile/src/app/transit`, `drive/transit`): licensed operators (with the "operate public transport" checks) list routes as stages with minutes and fares from the first stage, then post departures with the seats they want to sell on Sojona. Fares are fixed, with no negotiation. Passengers search by where they board, where they get off and the day, and book up to 4 seats. Booking charges the KSh 10 fee to each side and shows a boarding reference, the plate and the crew's number; the fare is paid to the crew as usual. Seats are counted per section of the route, so seats freed along the way are sold again. See [ADR 0012](docs/decisions/0012-matatu-and-bus.md).

## Places

Pickers search every town, centre and village in Kenya, nearest to the person first (`search_places`). The hand-picked main towns and Nairobi areas in `20261204000600_places.sql` load on the phone for instant suggestions; the rest come from the server as people type.

The full list comes from [GeoNames](https://www.geonames.org) and is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). To refresh it, download `KE.zip` (unzip to `KE.txt`) and `admin1CodesASCII.txt` from https://download.geonames.org/export/dump/ into one folder, then run `node supabase/scripts/places-from-geonames.mjs <folder>`. It rewrites `20261204002100_places_kenya_gazetteer.sql`; for a later refresh, rename the output to a new migration so already-loaded places are skipped by GeoNames id.
## Send Money top-ups

Until the till's Daraja Go Live is done, the owner can collect wallet top-ups on their own M-Pesa number: set the number and name on the admin site's **Send Money top-ups** page and switch it on. People send money, type the M-Pesa code in the app, and an administrator approves each one after checking the M-Pesa message. See ADR 0013.

## Pilot & promotions

For the small-town test (ADR 0014). Every new account gets a KSh 20 welcome bonus that is added after its first top-up of KSh 10 or more. The owner creates promo codes on the admin site's **Pilot & promotions** page; people type them in the wallet and the money arrives at once (once per person per code). While **quick start** is on, drivers go live with the front and back of their national ID; their other documents still go to the verification queue, and passengers see **ID added** until everything is approved (**Fully compliant**).

## Secrets

All keys live in Supabase Edge Function secrets (see `.env.example` for the names). No secret is ever committed or shipped in an app. The `.env` files are git-ignored.

## Before live payments

1. Daraja "Go Live" for store number 1516350 (till 1480838), done by the owner on the Daraja portal.
2. The owner saves the live keys with hidden input as `MPESA_PROD_CONSUMER_KEY`, `MPESA_PROD_CONSUMER_SECRET` and `MPESA_PROD_PASSKEY`, and sets `MPESA_PROD_SHORTCODE=1516350` and `MPESA_PROD_TILL_NUMBER=1480838`. Sandbox keys stay under their own names.
3. A new callback token in `MPESA_CALLBACK_TOKEN_NEXT` (done). New payments use it; the old `MPESA_CALLBACK_TOKEN` is still accepted for payments in flight and can be removed a day after going live.
4. Owner approval to set `MPESA_ENV=production`, then a KSh 10 test top-up.
5. Later: a scheduled reconciliation job that re-checks every user's payments still pending after a few minutes (`mpesa-reconcile` currently covers only the signed-in user, on request; the wallet screen calls it automatically).
