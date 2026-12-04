# 0009. Quotes and negotiation

Date: 2026-12-04
Status: accepted (stage 2 of the payment, pricing and negotiation work)

## Context

James's spec asks for:
- prices set by providers;
- customers comparing quotes;
- counter-offers from both sides, with a history that is never overwritten;
- an agreed price that is locked;
- chat tied to the request;
- numbers kept private until the link-up.

On 2026-12-04 he agreed to:
- keep **Quick ride** (a fixed fare, where the first driver to accept gets the ride) and add **Get quotes**;
- let quotes expire after 10 minutes and go to the 10 nearest drivers;
- allow chat only before the link-up, with phone numbers typed into it hidden. After the fee, both numbers are shown and Call dials the real number;
- let a shared-ride passenger propose a seat price within the cost-sharing range (KSh 3–10 per km), which the driver accepts or counters;
- charge the fee when the second person accepts the final price.

## Decision

### Driver rates

`driver_rates` holds one row per driver and vehicle type:
- starting charge, per km and minimum fare;
- waiting per minute and a night extra;
- a note for special charges, such as luggage.

A driver without their own rates gets suggestions from the platform fare rules.
- `price_from_rates` works out a suggested price and rounds it to KSh 10, the same rounding as fixed fares.
- The rates in force are copied into each quote (`rate_snapshot`), so later changes never alter a quote already sent.

### Get quotes

| Function | What it does |
| --- | --- |
| `request_quotes` | Opens a request, one per passenger at a time. It records the Quick ride fare as a guide and tells the 10 nearest online drivers of that type. |
| `open_quote_requests` | Gives a driver the open requests within reach, with a price suggested from their own rates. |
| `send_quote` | Sends one quote per driver per request. The driver can edit the price before sending. |
| `counter_offer` | Records a counter-offer. Turns alternate: you can't counter your own offer. Each side gets at most 5 offers. Each counter extends the request by up to 5 minutes. |
| `accept_offer` | Accepts the other side's latest offer. In one transaction it creates an `accepted` ride at the agreed fare (`rides.quote_id` set), charges both fees through `establish_connection` (or neither, with "pay both" available), marks the other quotes `lost`, and sets the driver's current ride. A retry returns the same ride. |

- `quote_offers` keeps every price either side put forward. A trigger refuses updates and deletes.
- From the moment of agreement, the ride uses the existing on-demand ride flow:
  - status steps;
  - phone numbers and the plate shown once accepted;
  - SOS;
  - ratings;
  - fee refunds on cancellation.
- A driver who cancels a negotiated ride ends it (`cancelled_by_driver`), because other drivers never agreed to that price. The passenger's fee is refunded and they can ask again.
- Quick rides still go back to searching when a driver cancels.

### Chat and private numbers

- `quote_messages` is the chat for one quote. `send_quote_message` writes to it, and only while the quote is open.
- `hide_contact_numbers` replaces Kenyan mobile numbers (in any common spacing, with or without +254) and any run of 9 or more digits with `[number hidden]`.
- Shared-ride booking chat gets the same treatment while the booking is still a request.
- Each attempt is recorded in `contact_share_blocks`, for the stage 3 abuse checks (3 attempts in 30 days). Only administrators can read that table.
- Number plates and short numbers pass through unchanged.

### Shared-ride seat price

- `offer_seat_price` lets either side propose a price per seat while the booking is a request. Turns alternate, with at most 5 offers each.
- `seat_price_range` sets the bounds:
  - lowest: the cost-sharing minimum for the passenger's own part of the route;
  - highest: the maximum for the whole journey.

  This keeps every price within cost sharing.
- `booking_offers` keeps the history permanently.
- How the price is agreed:
  - The driver confirms with `respond_to_booking` at the passenger's price, or at the listed price. They can't confirm their own counter-offer.
  - The passenger accepts the driver's counter with `accept_seat_price`, which is the link-up, so both fees are charged there.

## Consequences

- Fixed-fare Quick rides are unchanged for people who don't want to haggle.
- Every agreed price is a normal ride or booking, so the fees, refunds, safety and ratings built earlier apply without new code.
- Push notifications to drivers' locked phones still need the Expo account. Until then the driver app shows requests while it is open, as it does for Quick rides.
- Masked calling (calls through a number that hides both sides) stays a later option. For now Call dials the real number after the link-up.
