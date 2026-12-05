# 0006: On-demand rides (taxi, boda boda, tuk-tuk)

Date: 2026-12-04. Status: accepted.

## Context

Shared rides only help when someone happens to be driving your way. At night, or away from busy
routes, a passenger may find nobody. People also asked for the familiar model: request a taxi, boda
boda or tuk-tuk now, and a nearby driver comes. Drivers asked to wait wherever suits them, including
at home, and set off only once they have a job.

## Decisions

1. **Three vehicle types.** Vehicles gain the categories `motorbike` (one passenger seat) and
   `tuktuk` (up to three). Every vehicle maps to one on-demand class: `car` (taxi), `motorbike`
   (boda boda) or `tuktuk`.
2. **Fixed fare, shown before the request.** `fare_rules` holds, per country and class, a starting
   charge, a per-km and per-minute charge, a minimum and a night extra (22:00 to 05:00 Kenya time).
   Distance is the straight line times a road factor of 1.3 and time comes from an average town
   speed, until a routing provider is connected. Fares round to the nearest KES 10. The passenger
   pays the driver directly in cash or M-Pesa, so the price the app shows is the price paid.
3. **Fares are the owner's to set.** The seeded values are only a starting point. The platform owner
   and administrators change them on the admin site's Fares page; every change is audited with the
   before and after values. A request keeps the fare it was quoted.
4. **Going online is explicit and time-limited.** A driver picks a vehicle and goes online from their
   phone's position, or from an area they choose if they decline location. Being online lapses after
   12 hours so forgotten phones do not attract requests. The app refreshes the position every 30
   seconds while the online screen is open.
5. **Only checked drivers take paying passengers.** Going online and accepting require approved
   `identity` and `drive_commercial_passengers` checks (licence, PSV badge, good conduct, insurance),
   separate from the checks for sharing private journeys.
6. **Dispatch is a widening circle, first to accept wins.** A request is offered to free online
   drivers of the requested class within a starting radius (3 km for bodas and tuk-tuks, 4 km for
   taxis) that grows by the same amount every minute, up to a cap, for 3 minutes. The 10 nearest are
   notified straight away. Acceptance locks the row, so two drivers can never take the same ride.
   A search nobody takes ends as "no driver", and the passenger can try again or pick another type.
7. **Privacy until acceptance.** Drivers see the pickup area, note, destination, fare and the
   passenger's name and rating. Phone numbers and the plate appear only once a driver has
   accepted, and phones disappear again when the ride ends.
8. **Cancelling.** The passenger can cancel free of charge until the trip starts. A driver who can't
   make it hands the ride back to the search (audited), and the passenger is told.
9. **Safety and ratings reuse trip safety** (ADR 0005): SOS on a ride alerts only the safety team,
   with the phone's position when allowed; each side rates the other once within 14 days.

## Follow-ups

- Push notifications so drivers receive requests with the app closed. Needs an Expo (EAS) account
  created by the owner, then device tokens and a server-side sender.
- A routing provider for road distance and time, and a live map of the driver's approach.
- Cancellation fees and in-app payment through the M-Pesa till once it goes live.
- A scheduled job to expire searches (today they expire lazily whenever rides are read).
- Fares for other countries and cities as Sojona expands.

## Update 2026-12-05: online means reachable

James asked what makes a rider show as online, and how one account can both travel and provide.

- Going online is still a tap on Go online; data or an open app never does it. It lasts 12 hours or
  until Go offline.
- The app checks in every minute while the rider is online and open (`driver_still_here`), from any
  screen, and follows a GPS rider's position app-wide (`lib/presence.tsx`). Dispatch, the
  "drivers nearby" count and the live map use only riders heard from in the last 5 minutes
  (`driver_status.heard_at`). Opening the app again puts them straight back without a tap.
- Booking a ride or asking for quotes takes the person offline first; a rider in the middle of a trip
  can't book one. Switching Home to Travel while online asks whether to go offline.
- A slim "You're online" bar with Go offline shows on every screen except Go online, Drive & Earn's
  home and the ride screen.
- Still to come: push alerts and background location, which need the Expo account and a store build.
