import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { filterPlaces, type Place } from "../lib/rides";
import { mergePlaces, placePickerPosition, searchPlaces, type FoundPlace } from "../lib/places";
import type { Point } from "../lib/location";
import { findExactPlaces } from "../lib/geocode";
import { PinPicker, pinAvailable } from "./PinPicker";
import { useI18n } from "../i18n";
import { minTouch, radius, space, type, useColors } from "../theme/tokens";

/** Choose a place by typing part of its name. Main towns appear at once from the phone's list;
 * every other town, centre and village comes from the server, nearest to the person first.
 * With `exact`, the person can also find an exact spot (a building, stage or school) by name, or drop a pin. */
export function PlacePicker({ label, value, onChange, places, exclude = [], onRemove, exact = false }: {
  label: string;
  value: Place | null;
  onChange: (p: Place) => void;
  places: Place[];
  exclude?: string[];
  onRemove?: () => void;
  exact?: boolean;
}) {
  const c = useColors();
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(value === null);
  // Suggestions open once the person starts choosing, so an empty form is not a wall of lists.
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState<Point | null>(null);
  const [found, setFound] = useState<FoundPlace[]>([]);
  const [searching, setSearching] = useState(false);
  const [spots, setSpots] = useState<Place[]>([]);
  const [findingSpots, setFindingSpots] = useState(false);
  const [pinning, setPinning] = useState(false);

  // Where the person is, asked once when a picker first opens, so places near them come first.
  useEffect(() => {
    if (!open || near) return;
    let active = true;
    void placePickerPosition().then((p) => { if (active && p) setNear(p); });
    return () => { active = false; };
  }, [open, near]);

  // Ask the server a moment after typing stops (or straight away for "near me" with nothing typed).
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length === 1 || (!q && !near)) { setFound([]); return; }
    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      void searchPlaces(q, near, 8)
        .catch(() => [] as FoundPlace[])
        .then((r) => {
          if (!active) return;
          setFound(r);
          setSearching(false);
        });
    }, q ? 250 : 0);
    // A slow or lost connection must never leave "Searching…" on screen: give an answer after 8 seconds.
    const giveUp = setTimeout(() => { if (active) setSearching(false); }, 8000);
    return () => { active = false; clearTimeout(timer); clearTimeout(giveUp); setSearching(false); };
  }, [open, query, near]);

  // Exact spots by name, from the phone's map search, once the person has typed three letters or more.
  useEffect(() => {
    const q = query.trim();
    if (!open || !exact || q.length < 3) { setSpots([]); return; }
    let active = true;
    setFindingSpots(true);
    const timer = setTimeout(() => {
      void findExactPlaces(q).then((r) => {
        if (!active) return;
        setSpots(r);
        setFindingSpots(false);
      });
    }, 600);
    return () => { active = false; clearTimeout(timer); setFindingSpots(false); };
  }, [open, exact, query]);

  const choose = (p: Place) => { onChange(p); setEditing(false); setOpen(false); setQuery(""); setPinning(false); };
  // The pin starts on the chosen place, else where the person is, else central Nairobi.
  const pinStart: Point = value ?? near ?? { lat: -1.2864, lng: 36.8172 };
  const pinPicker = exact && pinAvailable ? (
    <PinPicker visible={pinning} start={pinStart} title={t.drive.pin.title(label)} onPick={choose} onClose={() => setPinning(false)} />
  ) : null;

  if (value && !editing) {
    return (
      <View style={{ marginBottom: space.lg }}>
        <Text style={[type.small, styles.label, { color: c.textSoft }]}>{label}</Text>
        <View style={[styles.selected, { borderColor: c.border, backgroundColor: c.surface }]}>
          <Ionicons name="location" size={20} color={c.brand} />
          <View style={{ flex: 1 }}>
            <Text style={[type.body, { color: c.text }]}>{value.name}</Text>
            <Text style={[type.small, { color: c.textMuted }]}>{value.region}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={() => { setQuery(""); setEditing(true); setOpen(true); }} hitSlop={8}>
            <Text style={[type.small, { color: c.brand, fontWeight: "600" }]}>{t.drive.change}</Text>
          </Pressable>
          {onRemove ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t.drive.remove} onPress={onRemove} hitSlop={8}>
              <Ionicons name="close-circle-outline" size={22} color={c.textMuted} />
            </Pressable>
          ) : null}
        </View>
        {exact && pinAvailable ? (
          <Pressable accessibilityRole="button" onPress={() => setPinning(true)} style={styles.pinLink} hitSlop={6}>
            <Ionicons name="pin-outline" size={16} color={c.brand} />
            <Text style={[type.small, { color: c.brand, fontWeight: "600" }]}>{t.drive.pin.adjust}</Text>
          </Pressable>
        ) : null}
        {pinPicker}
      </View>
    );
  }

  const allowed = (p: { id: string }) => !exclude.includes(p.id);
  const typed = query.trim().length > 0;
  // With nothing typed and the position known, the nearest places replace the main-towns list.
  const local = typed || found.length === 0 ? filterPlaces(places.filter(allowed), query, 6) : [];
  const matches: (Place & { distance_km?: number | null })[] = mergePlaces(local, found.filter(allowed), 8);
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={[type.small, styles.label, { color: c.textSoft }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholder={t.drive.searchPlace}
        placeholderTextColor={c.textMuted}
        value={query}
        onChangeText={(q) => { setQuery(q); setOpen(true); }}
        onFocus={() => setOpen(true)}
        autoFocus={editing && (value !== null || onRemove !== undefined)}
        autoCorrect={false}
        style={[styles.input, type.body, { color: c.text, borderColor: c.brand, backgroundColor: c.surface }]}
      />
      {open ? (
      <View style={[styles.list, { borderColor: c.border, backgroundColor: c.surface }]}>
        {matches.length === 0 && spots.length === 0 ? (
          <Text style={[type.small, { color: c.textMuted, padding: space.md }]}>{searching || findingSpots ? t.drive.searchingPlaces : query.trim() ? (exact ? t.drive.pin.noneTryPin(query.trim()) : t.drive.noPlaceNamed(query.trim())) : t.drive.noPlaceMatch}</Text>
        ) : matches.length === 0 ? null : (
          matches.map((p, i) => (
            <Pressable
              key={p.id}
              accessibilityRole="button"
              accessibilityLabel={`${p.name}, ${p.region}`}
              onPress={() => choose(p)}
              style={({ pressed }) => [
                styles.option,
                { borderTopColor: c.border, borderTopWidth: i === 0 ? 0 : StyleSheet.hairlineWidth, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={[type.body, { color: c.text, flex: 1 }]}>{p.name}</Text>
              <Text style={[type.small, { color: c.textMuted }]}>
                {p.distance_km != null ? `${p.region} · ${t.drive.kmAway(p.distance_km)}` : p.region}
              </Text>
            </Pressable>
          ))
        )}
        {spots.map((p) => (
          <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={`${p.name}, ${p.region}`} onPress={() => choose(p)}
            style={({ pressed }) => [styles.option, { borderTopColor: c.border, borderTopWidth: matches.length ? StyleSheet.hairlineWidth : 0, opacity: pressed ? 0.7 : 1 }]}>
            <Ionicons name="location" size={16} color={c.brand} />
            <View style={{ flex: 1, paddingVertical: space.xs }}>
              <Text style={[type.body, { color: c.text }]}>{p.name}</Text>
              <Text style={[type.small, { color: c.textMuted }]}>{p.region ? `${t.drive.pin.exactSpot} · ${p.region}` : t.drive.pin.exactSpot}</Text>
            </View>
          </Pressable>
        ))}
        {exact && findingSpots && (matches.length > 0 || spots.length > 0) ? (
          <Text style={[type.caption, { color: c.textMuted, padding: space.sm, paddingLeft: space.md }]}>{t.drive.pin.finding}</Text>
        ) : null}
      </View>
      ) : null}
      {exact && pinAvailable ? (
        <Pressable accessibilityRole="button" onPress={() => setPinning(true)} style={[styles.pinButton, { borderColor: c.border, backgroundColor: c.surface }]}>
          <Ionicons name="pin" size={18} color={c.brand} />
          <Text style={[type.small, { color: c.text, fontWeight: "600", flex: 1 }]}>{t.drive.pin.choose}</Text>
          <Ionicons name="chevron-forward" size={16} color={c.textMuted} />
        </Pressable>
      ) : null}
      {pinPicker}
      {value || onRemove ? (
        <Pressable accessibilityRole="button" onPress={() => (value ? setEditing(false) : onRemove?.())} style={{ marginTop: space.sm }}>
          <Text style={[type.small, { color: c.brand, fontWeight: "600" }]}>{value ? t.drive.keepPlace(value.name) : t.drive.remove}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { marginBottom: space.xs, fontWeight: "600" },
  selected: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: minTouch + 8, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md },
  input: { minHeight: minTouch, borderWidth: 2, borderRadius: radius.md, paddingHorizontal: space.md },
  list: { borderWidth: 1, borderRadius: radius.md, marginTop: space.xs, overflow: "hidden" },
  pinLink: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: space.sm, alignSelf: "flex-start" },
  pinButton: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: minTouch, marginTop: space.sm, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md },
  option: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: minTouch, paddingHorizontal: space.md },
});
