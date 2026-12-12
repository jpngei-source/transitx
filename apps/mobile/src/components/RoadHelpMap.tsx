import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import MapView, { Marker } from "react-native-maps";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useI18n } from "../i18n";
import type { Point } from "../lib/location";
import { formatDistance } from "../lib/rides";
import { ROAD_HELP_ICONS, type RoadHelpListing } from "../lib/roadHelp";
import { useMapMode } from "../lib/mapMode";
import { nativeMapsReady } from "../lib/mapsReady";
import { MapModeSwitch } from "./MapModeSwitch";
import { OsmMap, zoomForDelta } from "./OsmMap";
import { radius, space, useColors } from "../theme/tokens";

const USUAL = "#6B7280";

/** Road help near the person: businesses online now at their live spot (in colour), others at their usual spot (grey). */
export function RoadHelpMap(props: { center: Point; rows: RoadHelpListing[]; height?: number }) {
  return <NativeRoadHelpMap {...props} />;
}

function NativeRoadHelpMap({ center, rows, height = 280 }: { center: Point; rows: RoadHelpListing[]; height?: number }) {
  const c = useColors();
  const { t } = useI18n();
  const r = t.roadHelp;
  const [mode, setMode] = useMapMode();
  // Zoom out far enough to show the nearest few places.
  const span = useMemo(() => {
    const far = rows.slice(0, 5).reduce((m, x) => Math.max(m, x.distance_m), 3000);
    return Math.min(3, (far / 111_000) * 2.4);
  }, [rows]);
  return (
    <View style={[styles.frame, { height, borderColor: c.border, marginBottom: space.lg }]}>
      {!nativeMapsReady ? (
        <OsmMap center={center} zoom={zoomForDelta(span)} follow accessibilityLabel={r.title}
          markers={[
            ...rows.map((x) => {
              const live = x.online && x.live_lat != null && x.live_lng != null;
              return {
                id: x.listing_id, lat: live ? x.live_lat! : x.lat, lng: live ? x.live_lng! : x.lng, color: live ? c.brand : USUAL,
                glyph: "+", title: x.name,
                description: [r.categories[x.category], live ? r.liveNow : r.usually(x.location_name), r.away(formatDistance(x.distance_m))].join(" · "),
              };
            }),
            { id: "here", lat: center.lat, lng: center.lng, color: c.danger, pin: true, title: r.where },
          ]} />
      ) : <MapView style={StyleSheet.absoluteFill} mapType={mode} showsUserLocation toolbarEnabled={false} accessibilityLabel={r.title}
        region={{ latitude: center.lat, longitude: center.lng, latitudeDelta: span, longitudeDelta: span }}>
        <Marker coordinate={{ latitude: center.lat, longitude: center.lng }} title={r.where} pinColor={c.danger} />
        {rows.map((x) => {
          const live = x.online && x.live_lat != null && x.live_lng != null;
          return (
            <Marker key={x.listing_id} tracksViewChanges={false} anchor={{ x: 0.5, y: 0.5 }}
              coordinate={{ latitude: live ? x.live_lat! : x.lat, longitude: live ? x.live_lng! : x.lng }}
              title={x.name}
              description={[r.categories[x.category], live ? r.liveNow : r.usually(x.location_name), r.away(formatDistance(x.distance_m))].join(" · ")}>
              <View style={[styles.dot, { backgroundColor: live ? c.brand : USUAL }]}>
                <Ionicons name={ROAD_HELP_ICONS[x.category] as keyof typeof Ionicons.glyphMap} size={15} color="#FFFFFF" />
              </View>
            </Marker>
          );
        })}
      </MapView>}
      {nativeMapsReady ? <View style={styles.topLeft}><MapModeSwitch value={mode} onChange={setMode} /></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderWidth: 1, borderRadius: radius.lg, overflow: "hidden" },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#FFFFFF" },
  topLeft: { position: "absolute", top: space.sm, left: space.sm },
});
