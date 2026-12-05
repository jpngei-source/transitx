import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { Button, Loading, Notice, Screen } from "../../components/ui";
import { NumberStepper } from "../../components/NumberStepper";
import { WhenPicker, resolveWhen, type When } from "../../components/WhenPicker";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { isBackendConfigured } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { placeParam, searchWindow, upcomingDays, type Place, type TimeSlot } from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";

export default function Search() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const { places, failed, reload } = usePlaces();
  const days = useMemo(() => upcomingDays(new Date(), 14), []);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [when, setWhen] = useState<When>("now");
  const [day, setDay] = useState(days[1]);
  const [slot, setSlot] = useState<TimeSlot>("any");
  const [seats, setSeats] = useState(1);
  const [error, setError] = useState<string | null>(null);
  // Remounts the pickers after a swap so each shows its new place.
  const [swaps, setSwaps] = useState(0);

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        {isBackendConfigured ? <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} /> : null}
      </Screen>
    );
  }
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={reload} />
      </Screen>
    );
  }
  if (!places) return <Loading />;

  const chosen = resolveWhen(when, days, day, slot);

  const search = () => {
    if (!from || !to) return setError(t.drive.required);
    if (from.id === to.id) return setError(t.travel.samePlace);
    if (!searchWindow(chosen.day, chosen.slot)) return setError(t.travel.slotOver);
    setError(null);
    router.push({ pathname: "/travel/results", params: { from: placeParam(from), to: placeParam(to), day: chosen.day, slot: chosen.slot, seats: String(seats) } });
  };

  return (
    <Screen>
      <PlacePicker key={`from-${swaps}`} label={t.travel.from} value={from} onChange={setFrom} places={places} exclude={to ? [to.id] : []} />
      {from && to ? (
        <View style={{ alignItems: "flex-end", marginTop: -space.md, marginBottom: space.sm }}>
          <Button variant="quiet" label={`⇅ ${t.travel.swap}`} onPress={() => { setFrom(to); setTo(from); setSwaps((n) => n + 1); }} />
        </View>
      ) : null}
      <PlacePicker key={`to-${swaps}`} label={t.travel.to} value={to} onChange={setTo} places={places} exclude={from ? [from.id] : []} />
      <WhenPicker when={when} onWhen={setWhen} days={days} day={day} onDay={setDay} slot={slot} onSlot={setSlot} nowHint={t.travel.nowHint} />
      <NumberStepper label={t.travel.seats} value={seats} onChange={setSeats} min={1} max={7}
        decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      {error ? <Text accessibilityLiveRegion="polite" style={[type.small, { color: c.danger, marginBottom: space.md }]}>{error}</Text> : null}
      <Button label={t.travel.search} onPress={search} />
    </Screen>
  );
}
