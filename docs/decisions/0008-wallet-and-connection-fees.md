# 0008. Wallet and connection fees

Date: 2026-12-04
Status: accepted (stage 1 of the payment, pricing and negotiation work)

## Context

Sojona earns money by charging a small fixed fee when a customer and a provider link up. It is never a
percentage of the fare and there are no subscriptions. James confirmed these rules on 2026-12-04:

- Each side pays the fee once, when the link-up happens: a driver accepts a Quick ride, or a driver
  confirms a shared-ride booking. Searching, quoting, offers, chat and failed negotiations are free.
- The fee is KSh 10 per side. Boda boda and tuk-tuk are KSh 5 per side.
- Both sides are charged, or neither is. If one side is short, the other side may choose to pay both fees.
- If the other person cancels after the link-up, your fee comes back automatically. If you cancel, it
  does not. Disputes go to an administrator.
- The fare is paid straight to the driver (cash or M-Pesa). The wallet is for fees only.
- The wallet can't be withdrawn or transferred. It is fee credit, not stored money. This keeps Sojona
  clear of e-money rules. An advocate should confirm this before launch.
- A top-up is KSh 10 to KSh 1,000.
- Fees stay off until live M-Pesa top-ups work. The owner switches them on.

## Decision

### Ledger and balance

- `wallets` holds one balance per user. A check constraint keeps it from going below zero.
- `wallet_entries` is the append-only ledger. A trigger refuses every update and delete, even from the
  database owner. Each line records:
  - the signed amount and the balance after it;
  - a readable reference (`TOP-…`, `FEE-…`, `REF-…`, `ADJ-…`);
  - the link to the connection or payment behind it.
- All money moves through one internal function, `wallet_post`. It changes the balance and writes the
  ledger line in the same statement sequence.

### Top-ups

- The function `mpesa-stk-push` now only tops up wallets. The amount must sit within `fee_settings`. A
  database trigger checks the limits again when the payment is recorded.
- The wallet is credited by an `after update` trigger on `payment_intents`. It fires only when the status
  becomes `succeeded`, and that happens only after the callback or the reconcile job has confirmed the
  payment with Safaricom.
- `wallet_entries.payment_intent_id` is unique, so a payment is credited at most once. The existing
  final-status guard stops a settled payment from being re-opened.
- An amount mismatch is marked failed and held for review. It is never credited.

### Link-ups

- `connections` records each link-up:
  - who the customer and the provider are;
  - the fee per side and who paid what (`each`, `customer_pays_both`, `provider_pays_both`, or `free`
    during the free period);
  - the status.
- A partial unique index allows one live connection per ride or booking. A Quick ride that one driver
  hands back and another accepts has two rows.
- `establish_connection` locks both wallets in a fixed order (no deadlocks, no overspending), checks
  both balances, then debits both sides.
  - If a side is short, it raises an error with hint `own_short` or `other_short` and changes nothing.
    The app uses the hint to offer a top-up or "Pay both fees".
  - Calling it again for a live connection returns that connection and charges nobody.
- `end_connection` runs when someone cancels. The non-cancelling side gets back everything they paid,
  including a fee they covered for the other person. It runs once; after that the connection has ended.
- A Quick ride driver who has waited at the pickup for `noshow_wait_s` (5 minutes) and then cancels is
  treated as a passenger no-show. The driver's fee comes back.

### Hooks into the existing flows

| Action | Fee effect |
| --- | --- |
| `accept_ride(p_ride, p_pay_both)` | Charges both sides. The driver can choose to pay both. |
| `cancel_ride` | Passenger cancels: the driver is refunded. Driver cancels: the passenger is refunded, unless it is a no-show. |
| `respond_to_booking(..., p_pay_both)` | Accepting charges both sides. The passenger may have opted in with `set_booking_pay_both`; that is used only if the driver is short. |
| `cancel_booking`, `cancel_journey` | Whoever did not cancel is refunded. |
| `open_ride_requests` | Now shows the fee and a yes/no flag for whether the passenger can cover theirs. Balances stay private. |

Requests are not blocked when the requester is short, because the other side may choose to cover both
fees (James's change). The app warns them and offers a top-up.

### Owner control

- `set_fee_settings` covers the on/off switch and the top-up limits. `set_connection_fee` sets each
  fee. `adjust_wallet` makes a correction, which needs a reason and can't take a wallet below zero.
- All three are platform-owner only, need two-factor sign-in, and are audited.
- Administrators can read fee income (`fee_revenue`) and open a wallet (`admin_wallet`). Opening a
  wallet is itself audited.

### Live M-Pesa

- Live keys use their own secrets: `MPESA_PROD_CONSUMER_KEY`, `MPESA_PROD_CONSUMER_SECRET`,
  `MPESA_PROD_PASSKEY`, `MPESA_PROD_SHORTCODE` and `MPESA_PROD_TILL_NUMBER`.
- Going live is one switch, `MPESA_ENV=production`. With that switch on and a live key missing, the
  function fails loudly instead of falling back to sandbox keys.
- The callback accepts `MPESA_CALLBACK_TOKEN_NEXT` and the older `MPESA_CALLBACK_TOKEN`. New payments
  use the newest token, so the exposed token can be retired without dropping payments that are in flight.
- The callback and reconcile functions only look at payments from the current environment.

## Consequences

- Fees can't drift from the ledger. The tests check that the debits minus refunds in `wallet_entries`
  equal the net fee income in `connections`.
- Later stages plug into the same two functions:
  - Get quotes and negotiation: the fee is charged when the second person accepts the final price.
  - Cargo and matatu: they use the `cargo` and `matatu` fee rows already seeded.
- Masked calling, abuse checks, appeals and a full transaction search come in stages 2 and 3.
