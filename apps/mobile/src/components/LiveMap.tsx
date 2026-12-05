import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import MapView, { Marker } from "react-native-maps";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useI18n } from "../i18n";
import type { Point } from "../lib/location";
import { compass, summariseDrivers, type NearDriver } from "../lib/ondemand";
import { formatDistance } from "../lib/rides";
import { radius, space, type, useColors } from "../theme/tokens";

const CLASS_ICON = { motorbike: "bicycle", tuktuk: "car-sport", car: "car" } as const;
const BUSY = "#C2410C";
const PARKED = "#6B7280";

/**
 * A live map around a point: nearby online drivers (moving or parked, free or carrying a customer, and
 * which way they're heading), the pickup, and optionally the driver who accepted the ride.
 */
export function LiveMap({ center, drivers, pickup, myDriver, height = 240, showSummary = true }: {
  center: Point;
  drivers?: NearDriver[] | null;
  pickup?: Point | null;
  myDriver?: (Point & { label?: string }) | null;
  height?: number;
  showSummary?: boolean;
}) {
  const c = useColors();
  const { t } = useI18n();
  const m = t.ondemand.map;
  const region = useMemo(() => ({ latitude: center.lat, longitude: center.lng, latitudeDelta: 0.03, longitudeDelta: 0.03 }),
    [center.lat, center.lng]);
  const list = drivers ?? [];
  const sum = summariseDrivers(list);

  const describe = (d: NearDriver) => [
    d.busy ? m.busy : m.free,
    d.moving && d.heading_deg !== null ? m.moving(m.compass[compass(d.heading_deg)], d.speed_kmh) : m.parked,
    formatDistance(d.distance_m),
    m.seen(d.seen_s),
  ].join(" · ");

  return (
    <View style={{ marginBottom: space.lg }}>
      <View style={[styles.frame, { height, borderColor: c.border }]}>
        <MapView style={StyleSheet.absoluteFill} initialRegion={region} showsUserLocation showsMyLocationButton
          toolbarEnabled={false} accessibilityLabel={m.title}>
          {pickup ? (
            <Marker coordinate={{ latitude: pickup.lat, longitude: pickup.lng }} title={m.pickup} pinColor={c.brand} />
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
      </View>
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
});
