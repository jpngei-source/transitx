# 0005: Trip safety

Date: 2026-12-04. Status: accepted.

## Context

Passengers ride with people they have never met, and drivers carry strangers. Safety must work on
day one, before we have an SMS provider, live GPS or a hosted website, and it must never put anyone
at more risk.

## Decisions

1. **Emergency calls go straight from the phone.** The SOS screen dials 999 or 112 itself. TransitX
   is told in the background; nothing waits for our server.
2. **Emergency contacts are texted from the person's own phone**, through its messaging app, with the
   trip details. This works without an SMS provider and the person sees exactly what is sent.
3. **The other side of the trip is never told about an SOS.** If the danger is the other person,
   telling them makes it worse. Only platform admins (the safety team) see alerts, with two-factor
   sign-in, and every alert raised or closed is in the audit log.
4. **Repeat presses within 10 minutes update one alert** (and its location, once the app sends one)
   rather than flooding the safety team.
5. **Shared links are bearer tokens** of 256 random bits. They show route, times, driver name, car
   and plate (the plate only once the driver has confirmed), never phone numbers, and stop working
   12 hours after the planned arrival unless the trip is still under way. The sharer can turn a link
   off at any time.
6. **The driver starts and ends the journey.** Starting is allowed from one hour before departure and
   lapses requests the driver never answered, so nobody travels on an unconfirmed request. Ending
   completes every confirmed booking. A passenger can no longer cancel once the journey has started.
7. **Ratings are two-way, once per booking, within 14 days**, and shown only as an average after
   three ratings, so a single rating cannot be traced to its author. Comments are visible to the
   rater and admins only.

## Follow-ups

- Live location: add `expo-location`, send the position with each SOS press and show it on shared
  links. The database already stores it.
- Host the web app so shared links open in any browser (`EXPO_PUBLIC_WEB_URL`).
- Server-sent SMS to emergency contacts once an SMS provider is connected, as a backup when the
  phone cannot send.
- Close journeys a driver forgets to end (for example 6 hours after planned arrival).
- Act on low ratings: flag drivers whose average drops below a threshold for review.
