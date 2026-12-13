// Background tasks must be defined when the bundle loads, before anything renders.
import "../lib/backgroundLocation";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "../auth/AuthProvider";
import { I18nProvider, useI18n } from "../i18n";
import { PresenceProvider } from "../lib/presence";
import { PushKeeper } from "../components/PushKeeper";
import { AppUpdatesProvider } from "../lib/appUpdates";
import { useColors } from "../theme/tokens";

function RootStack() {
  const c = useColors();
  const { t } = useI18n();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: c.surface },
        headerTintColor: c.brand,
        headerTitleStyle: { color: c.text },
        contentStyle: { backgroundColor: c.background },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="sign-in" options={{ presentation: "modal", title: t.signIn.title }} />
      <Stack.Screen name="verification/index" options={{ title: t.verification.title }} />
      <Stack.Screen name="verification/[capability]" options={{ title: t.verification.title }} />
      <Stack.Screen name="drive/start" options={{ title: t.driveStart.title }} />
      <Stack.Screen name="drive/vehicles" options={{ title: t.drive.vehicles }} />
      <Stack.Screen name="drive/publish" options={{ title: t.drive.offerJourney }} />
      <Stack.Screen name="drive/journey/[id]" options={{ title: t.drive.journeyTitle }} />
      <Stack.Screen name="travel/search" options={{ title: t.travel.searchTitle }} />
      <Stack.Screen name="travel/results" options={{ title: t.travel.resultsTitle }} />
      <Stack.Screen name="travel/ride/[id]" options={{ title: t.travel.detailsTitle }} />
      <Stack.Screen name="chat/[booking]" options={{ title: t.chat.title }} />
      <Stack.Screen name="safety/[journey]" options={{ title: t.safety.title }} />
      <Stack.Screen name="safety/contacts" options={{ title: t.safety.contactsTitle }} />
      <Stack.Screen name="rate/[booking]" options={{ title: t.safety.rateTitle }} />
      <Stack.Screen name="trip/[token]" options={{ title: t.safety.sharedTitle }} />
      <Stack.Screen name="ride/request" options={{ title: t.ondemand.title }} />
      <Stack.Screen name="places/set" options={{ title: t.home.setHome }} />
      <Stack.Screen name="ride/[id]" options={{ title: t.ondemand.title }} />
      <Stack.Screen name="drive/online" options={{ title: t.ondemand.drive }} />
      <Stack.Screen name="wallet" options={{ title: t.wallet.title }} />
      <Stack.Screen name="invite" options={{ title: t.invite.title }} />
      <Stack.Screen name="account-delete" options={{ title: t.account.del.title }} />
      <Stack.Screen name="standing" options={{ title: t.standing.title }} />
      <Stack.Screen name="quotes/[id]" options={{ title: t.quotes.title }} />
      <Stack.Screen name="quote-chat/[quote]" options={{ title: t.quotes.chat }} />
      <Stack.Screen name="drive/rates" options={{ title: t.quotes.myPrices }} />
      <Stack.Screen name="cargo/index" options={{ title: t.cargo.myCargo }} />
      <Stack.Screen name="cargo/new" options={{ title: t.cargo.send }} />
      <Stack.Screen name="cargo/[id]" options={{ title: t.cargo.prices }} />
      <Stack.Screen name="cargo/job/[id]" options={{ title: t.cargo.jobTitle }} />
      <Stack.Screen name="drive/cargo" options={{ title: t.cargo.driveTitle }} />
      <Stack.Screen name="transit/index" options={{ title: t.transit.title }} />
      <Stack.Screen name="transit/book" options={{ title: t.transit.bookTitle }} />
      <Stack.Screen name="transit/ticket/[id]" options={{ title: t.transit.ticketTitle }} />
      <Stack.Screen name="drive/transit/index" options={{ title: t.transit.driveTitle }} />
      <Stack.Screen name="drive/transit/route" options={{ title: t.transit.newRoute }} />
      <Stack.Screen name="drive/transit/post" options={{ title: t.transit.postDeparture }} />
      <Stack.Screen name="road-help/index" options={{ title: t.roadHelp.title }} />
      <Stack.Screen name="road-help/listings" options={{ title: t.roadHelp.businessTitle }} />
      <Stack.Screen name="road-help/ask" options={{ title: t.roadHelp.ask.title }} />
      <Stack.Screen name="road-help/requests" options={{ title: t.roadHelp.requests.title }} />
      <Stack.Screen name="drive/transit/departure/[id]" options={{ title: t.transit.manifestTitle }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppUpdatesProvider>
      <I18nProvider>
        <AuthProvider>
          <PresenceProvider>
            <PushKeeper />
            <StatusBar style="auto" />
            <RootStack />
          </PresenceProvider>
        </AuthProvider>
      </I18nProvider>
      </AppUpdatesProvider>
    </SafeAreaProvider>
  );
}
