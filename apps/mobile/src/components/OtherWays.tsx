import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, SectionTitle } from "./ui";
import { useI18n } from "../i18n";
import { supabase } from "../lib/supabase";
import { formatMoney, placeParam, searchWindow, upcomingDays, type Place } from "../lib/rides";
import { services } from "../features";
import { space, type, useColors } from "../theme/tokens";

type Found = { count: number; fromMinor: number | null } | null;

/**
 * Every other way to make the same trip today, under the taxi, boda boda and tuk-tuk prices: shared
 * rides going that way and matatu or bus departures, with how many there are and the cheapest price.
 */
export function OtherWays({ from, to }: { from: Place; to: Place }) {
  const c = useColors();
  const { t } = useI18n();
  const o = t.ondemand.otherWays;
  const [shared, setShared] = useState<Found>(null);
  const [transit, setTransit] = useState<Found>(null);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    let active = true;
    const today = upcomingDays(new Date(), 1)[0];
    setShared(null);
    setTransit(null);
    const window = searchWindow(today, "any");
    if (services.rideSharing && window) {
      void client.rpc("search_journeys", {
        p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
        p_earliest: window.earliest.toISOString(), p_latest: window.latest.toISOString(), p_seats: 1,
      }).then(({ data, error }) => {
        if (!active) return;
        const rows = error ? [] : (data as { price_per_seat_minor: number }[]);
        setShared({ count: rows.length, fromMinor: rows.length ? Math.min(...rows.map((r) => Number(r.price_per_seat_minor))) : null });
      });
    } else setShared({ count: 0, fromMinor: null });
    if (services.publicTransport) {
      void client.rpc("search_transit", { p_from_lat: from.lat, p_from_lng: from.lng, p_to_lat: to.lat, p_to_lng: to.lng, p_day: today })
        .then(({ data, error }) => {
          if (!active) return;
          const rows = error ? [] : (data as { fare_minor: number }[]);
          setTransit({ count: rows.length, fromMinor: rows.length ? Math.min(...rows.map((r) => Number(r.fare_minor))) : null });
        });
    } else setTransit({ count: 0, fromMinor: null });
    return () => { active = false; };
  }, [from.lat, from.lng, to.lat, to.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  const today = upcomingDays(new Date(), 1)[0];
  const row = (icon: "people-outline" | "bus-outline", title: string, found: Found, go: () => void) => (
    <Pressable accessibilityRole="button" onPress={go} style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm }}>
        <Ionicons name={icon} size={24} color={c.brand} />
        <View style={{ flex: 1 }}>
          <Text style={[type.subheading, { color: c.text }]}>{title}</Text>
          <Text style={[type.small, { color: found && found.count > 0 ? c.success : c.textMuted }]}>
            {found === null ? o.checking : found.count === 0 ? o.noneToday
              : o.found(found.count, found.fromMinor !== null ? formatMoney(found.fromMinor) : null)}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
      </View>
    </Pressable>
  );

  return (
    <>
      <SectionTitle>{o.title}</SectionTitle>
      <Card style={{ marginBottom: space.lg }}>
        {row("people-outline", o.shared, shared, () => router.push({ pathname: "/travel/results",
          params: { from: placeParam(from), to: placeParam(to), day: today, slot: "any", seats: "1" } }))}
        {row("bus-outline", o.transit, transit, () => router.push({ pathname: "/transit",
          params: { from: placeParam(from), to: placeParam(to) } }))}
      </Card>
    </>
  );
}
