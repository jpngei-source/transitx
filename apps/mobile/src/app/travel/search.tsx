import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { Button, ChipGroup, Loading, Notice, Screen } from "../../components/ui";
import { NumberStepper } from "../../components/NumberStepper";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { isBackendConfigured } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { dayLabel, placeParam, searchWindow, upcomingDays, type Place, type TimeSlot } from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";

const SLOTS: TimeSlot[] = ["any", "morning", "afternoon", "evening"];
// Quick choices first, because most people looking for a shared ride need one soon, often while
// already standing by the road. "Another day" opens the full day and time choice.
type When = "now" | "today" | "tomorrowMorning" | "tomorrowAfternoon" | "tomorrowEvening" | "other";
const WHEN: When[] = ["now", "today", "tomorrowMorning", "tomorrowAfternoon", "tomorrowEvening", "other"];

export default function Search() {
  const c = useColors();
  const { t, language } = useI18n();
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

  // The day and part of the day each quick choice stands for.
  const chosen: { day: string; slot: TimeSlot } =
    when === "now" ? { day: days[0], slot: "now" }
    : when === "today" ? { day: days[0], slot: "any" }
    : when === "tomorrowMorning" ? { day: days[1], slot: "morning" }
    : when === "tomorrowAfternoon" ? { day: days[1], slot: "afternoon" }
    : when === "tomorrowEvening" ? { day: days[1], slot: "evening" }
    : { day, slot };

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
      <ChipGroup<When> label={t.travel.leaving} value={when} onChange={setWhen}
        options={WHEN.map((w) => ({ value: w, label: t.travel.whenOptions[w] }))} />
      {when === "now" ? <Text style={[type.small, { color: c.textMuted, marginTop: -space.sm, marginBottom: space.lg }]}>{t.travel.nowHint}</Text> : null}
      {when === "other" ? (
        <>
          <ChipGroup<string> label={t.travel.day} scroll value={day} onChange={setDay}
            options={days.map((d) => ({ value: d, label: dayLabel(d, language) }))} />
          <ChipGroup<TimeSlot> label={t.travel.when} value={slot} onChange={setSlot}
            options={SLOTS.map((s) => ({ value: s, label: t.travel.slots[s], disabled: !searchWindow(day, s) }))} />
        </>
      ) : null}
      <NumberStepper label={t.travel.seats} value={seats} onChange={setSeats} min={1} max={7}
        decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      {error ? <Text accessibilityLiveRegion="polite" style={[type.small, { color: c.danger, marginBottom: space.md }]}>{error}</Text> : null}
      <Button label={t.travel.search} onPress={search} />
    </Screen>
  );
}
