# 0013. Send Money top-ups to the owner's number

Date: 2026-12-04
Status: accepted

## Context

Wallet top-ups use the M-Pesa PIN prompt (STK Push), which Safaricom only offers for a till or paybill. The till (store 1516350, till 1480838) still needs Daraja Go Live, so the app runs in the sandbox and no real money moves. On 2026-12-04 James asked to collect top-ups on his own phone number until then. STK Push can't collect into a personal number, so the only way to use one is M-Pesa Send Money, checked by a person.

## Decision

- The owner sets a Kenyan number and the name M-Pesa shows for it on the admin site's **Send Money top-ups** page, and switches it on. It is off by default and the number is never in the code.
- While it is on, the wallet screen shows the number and name instead of the PIN prompt. The person sends the money, then enters the amount, the number they sent from and the 10-character M-Pesa code.
- A claim is a normal top-up payment intent with provider `mpesa-manual` and the code as its receipt. The existing rules therefore apply unchanged: KSh 10 to 1,000, the code can be claimed only once (unique receipt), credit happens exactly once when the status becomes `succeeded`, and a decided claim can't be reopened.
- An administrator (two-step sign-in) approves after finding the matching M-Pesa message: same code, amount and sender. Rejecting needs a reason, which the person sees. Both are audited.
- At most 3 claims per person can wait at once.

## Consequences

- Every top-up needs a person to check it, so credit can take hours. This is acceptable while fees are off and few people top up.
- A fake or mistyped code is caught only by the check; the app never trusts a claim on its own.
- When the till is live, switch Send Money off and the wallet goes back to the PIN prompt. Claims already waiting can still be decided.
