# 0015. Live map of nearby drivers

Date: 2026-12-05
Status: accepted

## Context

James (2026-12-05) wants passengers to see, before requesting, where riders really are, whether they are moving or parked, whether they already carry a customer and which way they are heading. Boda riders often say they are close when they are not, and the passenger waits.

## Decision

- **Maps:** `react-native-maps` 1.29.11, the version Expo SDK 58 bundles. It runs in Expo Go: Apple Maps on iPhone, Google Maps on Android. A store build for Android will need a Google Maps API key in James's Google account (`android.config.googleMaps.apiKey`). The web preview shows counts instead of a map.
- **Movement:** `update_driver_location` works out speed and heading from the previous position. Movements under 15 m count as GPS jitter. A driver counts as moving at 5 km/h or more within the last 90 seconds. The driver app now sends a position every 10 seconds or 15 metres while online.
- **`drivers_near(lat, lng, class)`:** returns up to 40 online drivers within 5 km with a fresh position (under 15 minutes old), nearest first. Each row has the vehicle type, the position rounded to about 10 m, the heading, the speed, moving, busy (has an accepted ride) and seconds since the last position. Signed-in users only.
- **Privacy:** no names, plates or phones before a link-up. A busy driver's passenger and destination are never shown, only the direction. Blocked pairs never see each other. After a driver accepts, the passenger sees that driver live on the map, from `ride_details`.

## Consequences

- Drivers' phones send positions more often, which uses more battery and data while online.
- Riders can't fake a position by typing it. They can still choose "set location by hand" when GPS is off. Positions older than 15 minutes drop off the map, and "seen x ago" shows how fresh each one is.

## Update 2026-12-05: bigger map, map styles, exact spots

- The map opens at 360 points tall (was 240) and has a full-screen button.
- Map style buttons: Map, Satellite, Terrain on Android (Google Maps). Apple Maps has no terrain view, so iPhones get Map, Satellite, Satellite + roads. The choice is remembered while the app is open.
- Pickup and drop-off on ride requests and cargo requests can be an exact spot:
  - typed by name ("Kapsabet Boys", "Naivas Eldoret"), looked up with the phone's own geocoder through `expo-location` (Android's system geocoder, Apple's on iPhone). No extra key or account, results limited to Kenya, 6-second time-out.
  - or a pin: a full-screen map with a fixed centre pin, the street under it, and an optional name riders will recognise ("Green gate opposite Naivas").
- No database change: a spot is a normal place (name up to 100 characters, inside the 120 limit, plus its coordinates).
- The phone geocoder is thin in rural Kenya, which is why the pin is always offered. A paid places search (Google Places) can replace it later if needed.
