import { Text } from "react-native";
import { ChipGroup } from "./ui";
import { useI18n } from "../i18n";
import { dayLabel, searchWindow, type TimeSlot } from "../lib/rides";
import { space, type, useColors } from "../theme/tokens";

// Quick choices first, because most people looking for a shared ride, matatu or bus need one soon,
// often while already standing by the road. "Another day" opens the full day and time choice.
export type When = "now" | "today" | "tomorrowMorning" | "tomorrowAfternoon" | "tomorrowEvening" | "other";
const WHEN: When[] = ["now", "today", "tomorrowMorning", "tomorrowAfternoon", "tomorrowEvening", "other"];
const SLOTS: TimeSlot[] = ["any", "morning", "afternoon", "evening"];

/** The day and part of the day a choice stands for. `days` starts with today. */
export function resolveWhen(when: When, days: string[], day: string, slot: TimeSlot): { day: string; slot: TimeSlot } {
  switch (when) {
    case "now": return { day: days[0], slot: "now" };
    case "today": return { day: days[0], slot: "any" };
    case "tomorrowMorning": return { day: days[1], slot: "morning" };
    case "tomorrowAfternoon": return { day: days[1], slot: "afternoon" };
    case "tomorrowEvening": return { day: days[1], slot: "evening" };
    default: return { day, slot };
  }
}

export function WhenPicker({ when, onWhen, days, day, onDay, slot, onSlot, nowHint, label }: {
  label?: string; when: When; onWhen: (w: When) => void; days: string[];
  day: string; onDay: (d: string) => void; slot: TimeSlot; onSlot: (s: TimeSlot) => void; nowHint: string;
}) {
  const c = useColors();
  const { t, language } = useI18n();
  return (
    <>
      <ChipGroup<When> label={label ?? t.travel.leaving} value={when} onChange={onWhen}
        options={WHEN.map((w) => ({ value: w, label: t.travel.whenOptions[w] }))} />
      {when === "now" ? <Text style={[type.small, { color: c.textMuted, marginTop: -space.sm, marginBottom: space.lg }]}>{nowHint}</Text> : null}
      {when === "other" ? (
        <>
          <ChipGroup<string> label={t.travel.day} scroll value={day} onChange={onDay}
            options={days.map((d) => ({ value: d, label: dayLabel(d, language) }))} />
          <ChipGroup<TimeSlot> label={t.travel.when} value={slot} onChange={onSlot}
            options={SLOTS.map((s) => ({ value: s, label: t.travel.slots[s], disabled: !searchWindow(day, s) }))} />
        </>
      ) : null}
    </>
  );
}
