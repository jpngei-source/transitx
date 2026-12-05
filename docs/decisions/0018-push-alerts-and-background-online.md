# 0018: Push alerts and staying online in the background

Date: 2026-12-05. Requested by James: "can I be on TikTok and be online?"

## Decision

Riders stay reachable while they use other apps or lock the phone. Ride, quote, cargo and road-help
requests (and other time-sensitive inbox items) ring the phone as push notifications.

- **Push through Expo's push service.** The installed app registers its Expo push token after
  sign-in (`register_push_token`) and forgets it on sign-out. A trigger on `notifications` queues
  push-worthy kinds in `push_outbox` for people with a phone; on Supabase, `pg_net` hands the queued
  row's id to the `push-send` Edge Function, which claims it once, writes a short English or
  Kiswahili text (`_shared/push/text.ts`) and sends it. Requests use a loud Android channel
  ("requests"); everything else a normal one. A tapped alert opens the same screen as the Inbox
  (`lib/noticeRoute.ts`) and marks it read. The Inbox stays the record: a failed push loses nothing.
- **Background location while online.** With location "Allow all the time", an online GPS rider runs
  a foreground service ("You're online on Sojona") that sends the position every 30 seconds, which
  also counts as checking in (ADR 0006 update). It stops when they go offline, the 12 hours end, or
  they sign out. Riders who picked a named waiting area are not tracked in the background.
- **Installed app.** Both need a build of the Sojona app (EAS, package `com.jpngei.sojona`); Expo Go
  on Android supports neither, so there the app behaves as before. `eas.json` has `development`,
  `preview` (APK to install directly for the pilot) and `production` (Play Store bundle) profiles.

## Secrets and accounts (James's own)

- Expo account and project `sojona` (project ID in app.json is not secret).
- Firebase project for Android push: `google-services.json` is an EAS **File** environment variable
  `GOOGLE_SERVICES_JSON`; the FCM V1 service-account key is uploaded to EAS credentials. Neither is
  in the repository.
- Google Maps for Android: EAS secret `GOOGLE_MAPS_API_KEY` (react-native-maps, ADR 0015).
- `app.config.js` reads those at build time.

## Deploy

1. `npx supabase db push --remote` (migration `20261205001200_push_alerts.sql`, enables `pg_net`).
2. `npx supabase functions deploy push-send --no-verify-jwt`.
3. `npx eas-cli build -p android --profile preview` and install the APK.

## Later

- Play Store: background location needs Google's declaration form and a short video.
- iOS build (Apple developer account).
- Retry of pushes that failed (`push-send` with `{}` retries the last 15 minutes) on a schedule.
