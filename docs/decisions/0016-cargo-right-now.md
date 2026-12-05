# 0016. Cargo "right now"

Date: 2026-12-05
Status: accepted

## Context

James (2026-12-05): cargo should work like share a ride and buses. A truck is often already on the road, empty or half empty, or about to leave, while someone at the roadside has a load that needs to go as fast as possible. The first cargo version was built around planned loads (ready now, tomorrow or in a few days, requests open 24 hours) and return trips listed by day.

## Decision

- **Sender:** the request page uses the same "When?" choices as share a ride: Right now (default), Later today, Tomorrow morning/afternoon/evening, Another day. Before sending a right-now load, the sender sees how many trucks with enough space are on the road heading their way (`cargo_space_now`, a count only, no names).
- **Urgent loads:** a load ready within two hours is `urgent`. Transporters on the road near the pickup are ranked first, 15 transporters are told instead of 10, and the request closes after 6 hours instead of 24, so nobody quotes for a load that has already gone.
- **Transporter:** "On the road with space?" now sits at the top of the cargo screen. Leaving "On the road now", "Within an hour" or "Within 3 hours" calls `post_road_space`, which sets `leaves_at` and `available_until` (two hours after leaving). One such offer per truck; a new one replaces the last. It drops off by itself when it runs out. Later days still use `post_return_trip`.
- **Matching:** a truck on the road matches when its current position is within 30 km of the pickup and its destination within 30 km of the drop-off, as for return trips. Loads needed now show "Needed now" on the transporter's list.

## Consequences

- No new fee: the cargo connection fee (KSh 10 each side) applies when a price is agreed, as before.
- Matching uses the place the driver gave when posting, not live GPS, so a truck that has moved on still matches loads near that place until the offer runs out (at most 5 hours after posting). Following the truck's live position is a possible later step.
