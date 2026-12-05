# 0014. Pilot launch: welcome bonus, promo codes and quick start for drivers

Date: 2026-12-05
Status: accepted

## Context

M-Pesa went live on 2026-12-05 (first payment, KSh 10, receipt UL52P56FPX). James wants to test Sojona in a small town with boda boda riders and friends before registering a company and doing the full paperwork. For that test he asked for (2026-12-05 06:08 EAT):

- connection fees switched on;
- KSh 20 extra in every wallet on sign-up, usable only after the person's first top-up of KSh 10 or more;
- drivers able to go live with just the front and back of their national ID during testing, with every other document still approved by an administrator, and fully compliant drivers shown as such;
- promo codes he can hand out that turn into wallet money in the app.

## Decision

- **Settings.** A one-row `launch_settings` table holds `pilot_quick_start` (on), `signup_bonus_minor` (KSh 20) and `bonus_unlock_topup_minor` (KSh 10). Only the platform owner changes them, on the admin site's **Pilot & promotions** page, and every change is audited.
- **Welcome bonus.** Each new profile gets a `signup_bonuses` row with the amount at sign-up time. When a wallet top-up of at least the unlock amount succeeds (M-Pesa or an approved Send Money claim), a trigger adds the bonus as a `bonus` wallet entry, once. Existing accounts were given the bonus too; those with a qualifying top-up already received it.
- **Promo codes.** The owner creates codes (typed or random, KSh 1 to 1,000, optional use limit, expiry and note) and can switch them off. `redeem_promo_code` adds a `promo` wallet entry at once. Each person can use a code once. Ten wrong codes in an hour block further tries for that person, so codes can't be guessed. Codes are only readable by administrators.
- **Quick start.** The identity check now asks for the national ID front and back (passport and selfie become optional). While quick start is on, `can_drive_on_demand`, `can_share_journeys` and `can_carry_cargo` also accept a driver whose ID is sent for checking (pending) or approved. Rejecting the ID ends quick start. Matatu and bus operators still need full approval.
- **Badges.** `provider_verified` now also needs the ID approved and is shown as **Fully compliant**. A driver on quick start shows **ID added**.
- Bonus and promo money is fee credit like the rest of the wallet: no withdrawals or transfers.

## Consequences

- During the pilot some drivers carry passengers before their licence and insurance are checked. Passengers can see this from the badge. Switching quick start off returns everyone to the full checks at once.
- Free wallet money is limited by the one-code-per-person rule, the use limits James sets and the top-up needed to unlock the bonus. Several accounts per person remain possible; the abuse checks and audit log are the backstop.
- Tests start with the pilot extras off (`freshDb()`), so the full rules stay covered; `freshDb({ pilot: true })` tests the pilot.
- Before a wider launch: switch quick start off, review the bonus, and have an advocate confirm the wallet and promotions against CBK e-money and consumer rules.

## Update, 2026-12-05: first top-up match replaces the flat KSh 20

James replaced the KSh 20 welcome bonus with a match on the first top-up: the first top-up is doubled, up to KSh 100 extra (KSh 10 gets 10, KSh 50 gets 50, KSh 200 gets 100). Later top-ups get nothing extra. A provider who tops up KSh 50 has KSh 100 to cover fees in their first weeks. Migration `20261205000800_first_topup_match.sql` keeps the same tables and settings: `signup_bonus_minor` is now the most the match adds (KSh 100) and `bonus_unlock_topup_minor` the smallest first top-up that counts (KSh 10). People who had a locked KSh 20 move to the match; people who already received KSh 20 are unchanged.
