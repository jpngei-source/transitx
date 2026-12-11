# 0017. Road help directory

Date: 2026-12-05
Status: accepted

## Context

James (2026-12-05) wants Sojona to help when something goes wrong on the road: finding the nearest mechanic, spare parts shop, towing service, hospital, fuel station or ambulance where the breakdown or accident happened, without cluttering the app. His rules:

- Businesses register for KSh 100 a month, pin their usual location and add contacts.
- While they keep paying they are listed, even when offline. When online, people see where they are before contacting them.
- The person with the emergency pays KSh 20 to get contacts, charged only once a day.

## Decision

- **Where it lives:** one slim "Trouble on the road?" row on the travel home screen opens Road help. Businesses reach "List your business on Road help" from Account and from the provider home. No new tab.
- **Emergency numbers first, always free:** 999 and 112 (national emergency) and 1199 (Kenya Red Cross) sit at the top of Road help and work even when signed out. Sojona never charges for them.
- **Kinds of help:** mechanic, towing, tyre repair, spare parts, fuel station, hospital or clinic, ambulance.
- **Listings (`road_help_listings`):** name, up to two Kenyan mobile numbers, pinned usual spot (by name or map pin), what they offer and opening hours. Up to 5 per account. A listing shows only while `paid_until` is in the future. `pay_road_help_listing` adds 30 days for the `road_help_listing` fee (KSh 100), up to about two months ahead.
- **Online:** `road_help_presence` turns all of a business's listings online with the phone's position, refreshed every 30 seconds or 50 metres while the listings screen is open. A position older than 15 minutes counts as offline, so a business that closes the app drops back to its usual spot by itself.
- **Finding help (`road_help_near`):** paid, visible listings within 50 km (or 200 km on request), nearest first, measured from the live position when online. Names, kinds, distances, notes, hours and live positions are free. Phone numbers appear only after `unlock_road_help`, which charges the `road_help_contacts` fee (KSh 20) and opens every contact for 24 hours. Paying again while open charges nothing.
- **Fees:** both are rows in `connection_fees`, so the owner changes them on Fees & wallets, and both are waived while fees are off. Charges are recorded in `road_help_charges` and appear in the fee income report as "road_help_listing" and "road_help_contacts".
- **Abuse:** restricted accounts can't list. Administrators can hide a fake listing (`admin_hide_road_help`, audited). Blocked pairs never see each other.

## Consequences

- Live position only updates while the business has the listings screen open. Background location for businesses is a possible later step.
- "Once a day" means 24 hours from payment, not a calendar day, so someone stuck late at night isn't charged again at midnight.
- No admin screen for listings yet; hiding is a database function for now.

## Update, 2026-12-05: help requests that businesses can answer

James added the other direction: a person in trouble can post "I need help" (kind, where, a short note) and businesses of that kind nearby find it and offer to help. Migration `20261205000900_road_help_requests.sql`:

- `request_road_help` opens one request per person for 3 hours and messages up to 20 businesses of that kind within 30 km, paid or not. `road_help_requests_near` lists open requests near a business's listings.
- `offer_road_help` lets a business offer; a business that would have to pay is told to top up first. The person sees the offers (`my_road_help_request`) and picks one with `accept_road_help_offer`.
- On the match both sides pay together or neither does: the person pays the contacts fee (KSh 20) unless contacts are already open for them today, and that payment opens directory contacts for 24 hours; a business with a paid listing pays nothing, one without pays the same KSh 20 (charge kind `match`). Then each side sees the other's number. Fee income shows `road_help_match` as its own line.

## Update 2026-12-11: places travellers need

James: "you forgot lodgings, hotels, petrol stations and anything a traveller may need." The directory
now lists, besides breakdown and medical help: batteries and auto electricians, car wash, secure
parking (long-distance lorry drivers), pharmacies and chemists, police stations, lodgings and guest
houses, hotels, food and restaurants, rest stops with washrooms, M-Pesa agents and ATMs, and shops.
"Fuel station" is now "Petrol station". Kinds live in `road_help_listing_kind()` (database) and
`ROAD_HELP_CATEGORIES` (app). "Ask for help" stays for urgent vehicle and medical help plus auto
electricians (`road_help_request_kind()`); travellers simply call a hotel or a chemist. Fees unchanged.
