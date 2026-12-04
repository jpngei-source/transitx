# 0011. Cargo: quotes, negotiation, jobs and return loads

Date: 2026-12-04
Status: accepted (stage 4 of the payment, pricing and negotiation work)

## Context

Cargo is the fourth Sojona service in the original plan, with return-load matching as its distinguishing feature: a lorry that delivers to Mombasa and drives back empty should be offered loads going back. James's payment spec (2026-12-04) applies the same model as rides: transporters set their own rates, owners compare quotes and negotiate, the freight price is paid directly to the transporter, and Sojona earns only a fixed connection fee from each side when a price is agreed. James set cargo requests to stay open for 24 hours.

## Decision

### Who can carry

- New vehicle categories: `light_truck` (canter), `lorry` and `trailer`, plus `vehicles.capacity_kg` (10 to 60,000 kg). Trucks carry goods only: the database refuses them for shared-ride journeys and for going online for passengers, and the app hides them from those pickers. Vans and pick-ups can do both once a capacity is set.
- Quoting needs the existing **carry cargo for hire** checks (driving licence, logbook, commercial insurance) on top of identity, through `can_carry_cargo`.
- Each transporter keeps one `cargo_profiles` row: base place, how far they'll go to collect, per km, optional per tonne, minimum charge, optional loading and waiting charges, a special-handling note, and an on/off switch for new loads.

### Requests and who hears about them

- An owner describes the load (type, description, weight, optional size, loading help), pickup and drop-off from the `places` list, and when it is ready (now, or 8 am Nairobi time up to three days ahead).
- Road distance is estimated as the straight line × 1.3 until road routing exists. The figure is labelled "≈" in the app.
- A request stays open for 24 hours. An owner can have at most 5 open at once. Requests are idempotent by key.
- Up to **10** transporters are told, in this order: those who listed a **return trip** along that route (pickup near the trip's start, drop-off near its end, within a day of the ready date, with enough free space), then the nearest by base. A transporter is only told if the load is within their reach **or** they are on the way, and they have an active vehicle that can carry the weight.
- The 10-transporter limit applies to notifications only. Any eligible transporter who opens "Loads near you" can still quote.

### Quotes and negotiation

- A quote is suggested from the transporter's own rates: distance × per km + tonnes × per tonne (+ loading if asked), at least the minimum, rounded to KSh 10. The parts are shown so the transporter can see how it was worked out, and they can change the price before sending. The rate card is copied into the quote, so later rate changes never alter it.
- The smallest of the transporter's vehicles that fits the weight is used by default.
- Either side can counter. Every offer is kept permanently in `cargo_offers`. A counter keeps the request open for at least 2 more hours so the other side has time to answer.
- Accepting the other side's latest offer locks the price, creates the `cargo_jobs` row and charges the fee through the shared `establish_connection` (both sides or neither). If one side's wallet is short, the accepting side can choose to pay both fees, as for rides. Accepting is idempotent.

### Contact and the job

- Before agreement the only contact is chat, which hides phone numbers exactly as for rides, and records attempts for the abuse checks (ADR 0010).
- After agreement both phone numbers and the plate appear on the job screen. The transporter marks the load **collected**, then **delivered**.
- Either side can cancel only before collection. The person who cancels loses their fee; the other side is refunded (`end_connection`), as for rides.
- After delivery each side rates the other once (`ratings.cargo_job_id`, roles `cargo_owner` and `transporter`).

### Fees

The fee is the existing `cargo` connection fee: KSh 10 per side, whatever the freight price, with no percentage. It stays off until M-Pesa is live, like every other fee.

### Abuse checks

The ADR 0010 patterns apply to cargo: a negotiation with a counter-offer that ends declined, withdrawn or expired counts for both people; losing because the owner chose another transporter does not. Restricted accounts can't post requests, quote or accept.

## Consequences

- Distances are estimates. When road routing is added, `cargo_requests.distance_m` should be replaced by the routed distance; quotes already store their own price, so nothing else changes.
- Notifications reach transporters only through the in-app inbox until push alerts are set up (needs an Expo account).
- Payment of the freight itself stays between owner and transporter. Sojona does not hold or guarantee it, which keeps the wallet clear of CBK e-money rules; the job screen says so.
- Goods-in-transit insurance is recommended in verification but not required. Whether to require it for some cargo types (for example machinery or livestock) is a decision for James with a Kenyan advocate or insurer.
