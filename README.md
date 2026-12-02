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

**Mobile app foundation** (`apps/mobile`, Expo SDK 58 with Expo Router): four tabs (Home, Trips, Inbox, Account), Travel and Drive & Earn modes, phone-number sign-up with SMS code and name, trust badge, Verification centre reading live requirements, English and Kiswahili, light and dark themes. Services not yet built are shown as "Coming soon" and cannot be tapped. Run it with `cd apps/mobile && npm install && npx expo start` after copying `.env.example` to `.env.local` and filling in the Supabase URL and publishable key. Check it with `npm run typecheck`.


**M-Pesa Daraja STK Push, sandbox only.**

- `supabase/functions/_shared/payments/types.ts`: the `PaymentProvider` interface every gateway implements.
- `supabase/functions/_shared/payments/mpesa-daraja.ts`: the Daraja adapter (OAuth token, STK Push, status query, callback parsing, phone normalisation).
- `supabase/functions/mpesa-stk-push`: starts a payment for the signed-in user. It refuses to run outside sandbox.
- `supabase/functions/mpesa-callback`: receives Safaricom's result, confirms it with Safaricom, and updates only pending payments.
- `supabase/migrations/20261202000100_payment_intents.sql`: the payments table with row-level security.

Run the tests (Node 22.18 or later):

```
npm test
```

## Secrets

All keys live in Supabase Edge Function secrets (see `.env.example` for the names). No secret is ever committed or shipped in an app. The `.env` files are git-ignored.

## Before live payments

1. A registered business M-Pesa paybill or till number, with its Daraja production credentials and passkey.
2. `mpesa-stk-push` changed to charge a booking's server-side amount rather than an amount sent by the app.
3. A reconciliation job that re-checks payments still pending after a few minutes.
4. Owner approval to set `MPESA_ENV=production`.
