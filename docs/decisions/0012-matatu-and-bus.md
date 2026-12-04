# 0012. Matatu and bus: routes, fixed fares and seat booking

Date: 2026-12-04
Status: accepted (stage 5 of the payment, pricing and negotiation work)

## Context

Public transport is the last of the four Sojona services in the original plan. James's payment spec covers it as "public transport operators", and on 2026-12-04 he accepted the recommendation that matatu and bus fares stay **fixed by the operator, with no negotiation**: a stage fare board is how the trade already works, and negotiating per seat would slow boarding for everyone.

In Kenya, matatus and buses must belong to a SACCO or licensed operator, carry an NTSA PSV licence, pass inspection and hold PSV insurance. Sojona already has an **operate public transport** verification capability with exactly those documents.

## Decision

### Operators, vehicles and routes

- New vehicle categories `matatu` (up to 33 passenger seats, covering 14-seaters and minibuses) and `bus` (up to 70). Cars stay at 7. Matatus and buses are refused for private shared rides and for going online for taxi-style rides.
- Only accounts with identity and **operate public transport** checks can list routes and post departures (`can_operate_transit`).
- A route is a list of stages in order. Each stage has a place, the minutes from the first stage, and the fare from the first stage. The route also has a **shortest-hop fare**.
- The fare between two stages is the difference between their fares from the first stage, but never below the shortest-hop fare. For example, Ngong 0 → Karen 50 → Prestige 80 → CBD 100 with a KSh 50 shortest hop gives Karen → Prestige KSh 50, not 30.
- Operators can add the return route in one tap (stages reversed, same times and fares between them), change fares at any time, and stop selling a route. Seats already booked keep the fare they were booked at.

### Departures

- A departure is one vehicle on one route at a time, posted from 10 minutes to 14 days ahead, once or every day for up to 7 days.
- The operator chooses how many seats to sell on Sojona, up to the vehicle's seats, so some can stay for people boarding at the stage.
- One vehicle can't be on two departures that overlap, allowing 10 minutes to turn round (an exclusion constraint).
- An optional crew phone number and note are shown to booked passengers.

### Finding and booking

- Passengers choose where they board, where they get off and the day. Search uses the nearest stage within 3 km of each place, so a passenger doesn't need to know the stage names.
- Seats are counted **per section of the route**. A seat freed at Karen can be sold again from Karen onwards. The departure row is locked for each booking, so seats can't be oversold.
- Booking is the link-up. By listing the fare, the operator has already agreed to it, so the passenger's booking is the second acceptance. The `matatu` connection fee (KSh 10 each side) is charged then through the shared `establish_connection`: both or neither.
- If the operator's wallet is short, the passenger can pay both fees, as for rides and cargo. Bookings take up to 4 seats and are idempotent by key.
- The fare is paid to the crew as usual, in cash or to the SACCO's till. Sojona never holds it.
- After booking, the passenger sees a 6-character boarding reference, the plate, the operator's number and the crew's number. The operator sees the passenger's name and number on the manifest.

### Cancelling and boarding

- A passenger can cancel until boarding time. Their fee is kept and the operator's is refunded.
- An operator can cancel a departure before it leaves, with a reason sent to every passenger. Every passenger's fee is refunded; the operator's fees aren't.
- The crew checks passengers in from an hour before boarding, marks no-shows only after boarding time (both fees are kept: the seat was held), and marks the departure as left and arrived.

### Abuse checks and restrictions

- ADR 0010's quick-cancellation rule applies. An operator cancelling a whole departure counts **once** (context `departure`), not once per passenger.
- Restricted accounts can't list routes, post departures or book.

## Consequences

- Stage locations come from the shared `places` list. Operators whose stages aren't listed will need them added, which today is a database task. An "add a stage" request flow for operators is a sensible follow-up.
- Arrival times are the operator's estimates; there is no live tracking of matatus yet.
- Ratings for matatu trips are not built yet; search shows the operator's existing rating from other services.
- Fare changes at peak hours or in rain, which are common, need the operator to change the route's fares. Time-of-day fares are a possible follow-up if operators ask for them.
- A SACCO with many vehicles uses one operator account. Separate logins for each crew are not built yet; the crew can use the operator account on a shared phone.
