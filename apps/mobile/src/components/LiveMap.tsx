import { useMemo, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import MapView, { Marker } from "react-native-maps";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useI18n } from "../i18n";
import type { Point } from "../lib/location";
import { compass, summariseDrivers, type NearDriver } from "../lib/ondemand";
import { formatDistance } from "../lib/rides";
import { useMapMode } from "../lib/mapMode";
import { nativeMapsReady } from "../lib/mapsReady";
import { OsmMap, type OsmMarker } from "./OsmMap";
import { MapModeSwitch } from "./MapModeSwitch";
import { radius, space, type, useColors } from "../theme/tokens";

const CLASS_ICON = { motorbike: "bicycle", tuktuk: "car-sport", car: "car" } as const;
const CLASS_GLYPH = { motorbike: "🏍", tuktuk: "🛺", car: "🚕" } as const;
const BUSY = "#C2410C";
const PARKED = "#6B7280";

/**
 * A live map around a point: nearby online drivers (moving or parked, free or carrying a customer, and
 * which way they're heading), the pickup, and optionally the driver who accepted the ride. It can be
 * opened full screen, and shown as a map, satellite photo or terrain.
 */
function NativeLiveMap({ center, drivers, pickup, dropoff, myDriver, height = 360, showSummary = true }: {
  center: Point;
  drivers?: NearDriver[] | null;
  pickup?: Point | null;
  dropoff?: Point | null;
  myDriver?: (Point & { label?: string }) | null;
  height?: number;
  showSummary?: boolean;
}) {
  const c = useColors();
  const { t } = useI18n();
  const m = t.ondemand.map;
  const region = useMemo(() => ({ latitude: center.lat, longitude: center.lng, latitudeDelta: 0.03, longitudeDelta: 0.03 }),
    [center.lat, center.lng]);
  const [mode, setMode] = useMapMode();
  const [full, setFull] = useState(false);
  const insets = useSafeAreaInsets();
  const list = drivers ?? [];
  const sum = summariseDrivers(list);

  const describe = (d: NearDriver) => [
    d.busy ? m.busy : m.free,
    d.moving && d.heading_deg !== null ? m.moving(m.compass[compass(d.heading_deg)], d.speed_kmh) : m.parked,
    formatDistance(d.distance_m),
    m.seen(d.seen_s),
  ].join(" · ");

  // Without a Google Maps key (Android), the same markers go on a free OpenStreetMap map instead.
  const osmMarkers: OsmMarker[] = [
    ...list.map((d, i) => ({
      id: `d${i}`, lat: d.lat, lng: d.lng, color: d.busy ? BUSY : d.moving ? c.success : PARKED,
      heading: d.moving && d.heading_deg !== null ? d.heading_deg : null, glyph: CLASS_GLYPH[d.vehicle_class],
      title: t.ondemand.classes[d.vehicle_class], description: describe(d),
    })),
    ...(myDriver ? [{ id: "mine", lat: myDriver.lat, lng: myDriver.lng, color: c.brand, glyph: "●", title: myDriver.label ?? m.yourDriver }] : []),
    ...(dropoff ? [{ id: "drop", lat: dropoff.lat, lng: dropoff.lng, color: c.danger, pin: true, title: m.dropoff }] : []),
    ...(pickup ? [{ id: "pick", lat: pickup.lat, lng: pickup.lng, color: c.brand, pin: true, title: m.pickup }] : []),
  ];
  const map = !nativeMapsReady ? (
    <OsmMap center={center} zoom={13.6} markers={osmMarkers} follow accessibilityLabel={m.title} />
  ) : (
    <MapView style={StyleSheet.absoluteFill} initialRegion={region} mapType={mode} showsUserLocation showsMyLocationButton
      toolbarEnabled={false} accessibilityLabel={m.title}>
      {pickup ? (
        <Marker coordinate={{ latitude: pickup.lat, longitude: pickup.lng }} title={m.pickup} pinColor={c.brand} />
      ) : null}
      {dropoff ? (
        <Marker coordinate={{ latitude: dropoff.lat, longitude: dropoff.lng }} title={m.dropoff} pinColor={c.danger} />
      ) : null}
      {myDriver ? (
        <Marker coordinate={{ latitude: myDriver.lat, longitude: myDriver.lng }} title={myDriver.label ?? m.yourDriver}
          tracksViewChanges={false}>
          <View style={[styles.dot, styles.mine, { backgroundColor: c.brand }]}>
            <Ionicons name="person" size={16} color={c.onBrand} />
          </View>
        </Marker>
      ) : null}
      {list.map((d, i) => {
        const colour = d.busy ? BUSY : d.moving ? c.success : PARKED;
        const arrow = d.moving && d.heading_deg !== null;
        return (
          <Marker key={`${i}-${d.lat}-${d.lng}`} coordinate={{ latitude: d.lat, longitude: d.lng }}
            title={t.ondemand.classes[d.vehicle_class]} description={describe(d)} tracksViewChanges={false}
            anchor={{ x: 0.5, y: 0.5 }}>
            <View style={[styles.dot, { backgroundColor: colour }]}>
              {arrow ? (
                // The "navigate" glyph points north-east, so turn it back 45 degrees first.
                <Ionicons name="navigate" size={15} color="#FFFFFF" style={{ transform: [{ rotate: `${d.heading_deg! - 45}deg` }] }} />
              ) : (
                <Ionicons name={CLASS_ICON[d.vehicle_class]} size={15} color="#FFFFFF" />
              )}
            </View>
          </Marker>
        );
      })}
    </MapView>
  );

  return (
    <View style={{ marginBottom: space.lg }}>
      <View style={[styles.frame, { height, borderColor: c.border }]}>
        {full ? null : map}
        {nativeMapsReady ? <View style={styles.topLeft}><MapModeSwitch value={mode} onChange={setMode} /></View> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={m.expand} onPress={() => setFull(true)} hitSlop={6}
          style={[styles.roundButton, styles.topRight, { backgroundColor: c.surface, borderColor: c.border }]}>
          <Ionicons name="expand" size={20} color={c.text} />
        </Pressable>
      </View>
      <Modal visible={full} animationType="slide" onRequestClose={() => setFull(false)} statusBarTranslucent>
        <View style={{ flex: 1, backgroundColor: c.background }}>
          {map}
          {nativeMapsReady ? <View style={[styles.topLeft, { top: insets.top + space.sm }]}><MapModeSwitch value={mode} onChange={setMode} /></View> : null}
          <Pressable accessibilityRole="button" accessibilityLabel={m.close} onPress={() => setFull(false)} hitSlop={6}
            style={[styles.roundButton, styles.topRight, { top: insets.top + space.sm, backgroundColor: c.surface, borderColor: c.border }]}>
            <Ionicons name="close" size={22} color={c.text} />
          </Pressable>
          {showSummary ? (
            <View style={[styles.sheet, { paddingBottom: insets.bottom + space.md, backgroundColor: c.surface, borderColor: c.border }]}>
              <Text style={[type.small, { color: c.text }]}>
                {drivers === null || drivers === undefined ? m.loading : sum.total === 0 ? m.none : m.summary(sum.total, sum.free, sum.moving, sum.busy)}
              </Text>
              <View style={styles.legend}>
                <Legend colour={c.success} label={m.legendMoving} />
                <Legend colour={PARKED} label={m.legendParked} />
                <Legend colour={BUSY} label={m.legendBusy} />
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
      {showSummary ? (
        <>
          <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>
            {drivers === null || drivers === undefined ? m.loading : sum.total === 0 ? m.none : m.summary(sum.total, sum.free, sum.moving, sum.busy)}
          </Text>
          <View style={styles.legend}>
            <Legend colour={c.success} label={m.legendMoving} />
            <Legend colour={PARKED} label={m.legendParked} />
            <Legend colour={BUSY} label={m.legendBusy} />
          </View>
        </>
      ) : null}
    </View>
  );
}

function Legend({ colour, label }: { colour: string; label: string }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colour }} />
      <Text style={[type.caption, { color: c.textMuted }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderWidth: 1, borderRadius: radius.lg, overflow: "hidden" },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#FFFFFF" },
  mine: { width: 34, height: 34, borderRadius: 17 },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: space.md, marginTop: space.xs },
  topLeft: { position: "absolute", top: space.sm, left: space.sm },
  topRight: { position: "absolute", top: space.sm, right: space.sm },
  roundButton: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: "center", justifyContent: "center",
    shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 3 },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
    paddingHorizontal: space.lg, paddingTop: space.md },
});

/** The live map: Google or Apple maps where available, otherwise free OpenStreetMap maps. */
export function LiveMap(props: Parameters<typeof NativeLiveMap>[0]) {
  return <NativeLiveMap {...props} />;
}
