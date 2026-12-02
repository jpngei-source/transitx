# 0001: Payments behind a provider interface, confirmed on the server

Date: 2026-12-02. Status: accepted.

## Context

TransitX starts in Kenya with M-Pesa but must add cards and other countries' gateways later. Payment confirmation is a common target for fraud.

## Decision

- Business code depends only on `PaymentProvider` (`supabase/functions/_shared/payments/types.ts`). M-Pesa Daraja is the first adapter.
- Gateway credentials exist only as Supabase server secrets.
- Daraja callbacks are unsigned. A callback is used only to identify the payment, and its result is confirmed with Safaricom's status query before anything changes. The callback URL carries a secret path token.
- A payment intent can leave `pending` once, so replayed callbacks have no effect (enforced by a database trigger).
- Amounts are whole integers in the provider's unit (whole shillings for M-Pesa).

## Consequences

Adding a gateway means writing one adapter. Every confirmation costs one extra status query to the gateway, which is acceptable for the safety it gives.
