# 0010. Abuse checks, warnings and appeals

Date: 2026-12-04
Status: accepted (stage 3 of the payment, pricing and negotiation work)

## Context

Sojona earns its fee when a passenger and a driver link up. That only works if people don't use the app to find each other and then arrange trips privately. James's spec asks for checks against this, an admin revenue dashboard and transaction search.

On 2026-12-04 James agreed that, over 30 days:
- 3 cancellations soon after a link-up revealed the other person's number,
- 5 negotiations with the same person that end without agreement, or
- 3 attempts to share a phone number in chat before a link-up

each count as a pattern. Warnings 1 and 2 are automatic. Only an administrator can restrict an account, and people can appeal.

## Decision

### Signals

`abuse_signals` records one row per event, unique per person, pattern and subject, so a retry never counts twice. Triggers write them; the app can't.

| Pattern | Recorded when | Not counted |
| --- | --- | --- |
| `cancel_after_reveal` | A person cancels a link-up within 10 minutes of it starting (`connections` moves to a cancelled status). | A no-show: the driver ends the ride, which is booked as the passenger's cancellation for fees, but the passenger pressed nothing. A cancellation after 10 minutes. A driver cancelling a whole shared-ride journey counts once, not once per passenger. |
| `abandoned_negotiation` | A quote with at least one counter-offer ends declined, withdrawn, expired, or because the passenger cancelled the request. Recorded for both people, counted per pair. | A quote with no counter-offer. A quote that lost because the passenger agreed with another driver: that is normal comparing. |
| `number_share` | A chat message had a phone number hidden (`contact_share_blocks`). | Plates and short numbers, which the chat lets through. |

The checks use counts and times only, never message text.

### Escalation

`record_abuse_signal` counts the person's signals for that pattern since their last warning for it, within the window:
1. Below the threshold, nothing happens.
2. At the threshold, if the person has had fewer than 2 warnings in the window, they get the next warning (`account_warnings`) and an inbox message.
3. Otherwise a case opens (`abuse_cases`, at most one open per person) for an administrator. Nothing is restricted automatically.

Each step needs a fresh set of signals, so one burst can't produce two warnings.

All numbers live in `abuse_settings` (window 30 days, reveal window 10 minutes, thresholds 3, 5 and 3, automatic warnings 2).

### Decisions and appeals

- `decide_abuse_case` (platform owner or administrator with two-factor sign-in) restricts for 1 to 365 days or closes the case with no action. A note the person sees is required. It is audited and the person is told.
- A restriction is enforced in the database: `refuse_if_restricted` triggers stop new rides, quote requests, quotes, bookings, journeys and link-ups, and a restricted driver can't go online. The error carries hint `restricted`, so the app can link to Account standing. Trips already under way, the wallet and messages keep working.
- `appeal_abuse_case` lets the person appeal a restriction once, in 10 to 1,000 characters.
- `decide_appeal` upholds or lifts. When another owner or administrator exists, the person who made the decision can't answer the appeal. Audited; the person is told.

### Where people see it

- App: Account > Account standing shows the patterns, the person's warnings, any restriction with the administrator's note, and the appeal form. Inbox messages for warnings, restrictions, closed cases and appeal answers open that screen.
- Admin site: **Account reviews** lists cases waiting for a decision or an appeal answer, restricted accounts, or all, with what was counted. Reviewers and support staff can read it; only the owner and administrators decide.
- Admin site, **Fees & wallets**: net fee income per day for 30 days (`fee_revenue_daily`, Nairobi days) and a transaction search (`admin_search_transactions`) by Sojona reference, M-Pesa receipt, phone or name across wallet entries and M-Pesa payments. Searches are audited.

## Consequences

- Honest users are never restricted by a machine; the worst automatic outcome is a warning.
- The thresholds can be tuned without code by changing `abuse_settings` (owner, in the database for now; an admin screen can follow if James wants one).
- People who arrange trips privately without ever linking up on Sojona can't be detected. The checks cover the realistic shortcut: linking up once, then cancelling and continuing privately.
- Kiswahili strings for the new screen should be reviewed by a native speaker with the rest before launch.
