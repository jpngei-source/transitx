import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import MapView, { type Region } from "react-native-maps";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { nativeMapsReady } from "../lib/mapsReady";
import { useI18n } from "../i18n";
import { addressAt } from "../lib/geocode";
import { currentPosition, type Point } from "../lib/location";
import { useMapMode } from "../lib/mapMode";
import { pinnedPlace, type Place } from "../lib/rides";
import { minTouch, radius, space, type, useColors } from "../theme/tokens";
import { Button } from "./ui";
import { MapModeSwitch } from "./MapModeSwitch";
import { OsmMap, type OsmMapHandle } from "./OsmMap";

// Google or Apple maps where available, otherwise free OpenStreetMap maps, so pins work in every build.
export const pinAvailable = true;

/**
 * Full-screen map with a pin fixed in the middle: the person moves the map until the pin sits on the
 * exact gate, stage or building, can give the spot a name riders will recognise, and confirms.
 */
export function PinPicker({ visible, start, title, onPick, onClose }: {
  visible: boolean;
  start: Point;
  title: string;
  onPick: (p: Place) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const { t } = useI18n();
  const s = t.drive.pin;
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useMapMode();
  const map = useRef<MapView>(null);
  const osm = useRef<OsmMapHandle>(null);
  const [spot, setSpot] = useState<Point>(start);
  const [address, setAddress] = useState<{ name: string | null; area: string | null } | null>(null);
  const [name, setName] = useState("");

  // Start again from where the picker was opened each time it opens.
  useEffect(() => {
    if (!visible) return;
    setSpot(start);
    setName("");
    setAddress(null);
  }, [visible, start.lat, start.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  // Look up the address under the pin once the map stops moving.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setAddress(null);
    const timer = setTimeout(() => { void addressAt(spot).then((a) => { if (active) setAddress(a); }); }, 500);
    return () => { active = false; clearTimeout(timer); };
  }, [visible, spot]);

  const goToMe = async () => {
    const p = await currentPosition();
    if (p && !nativeMapsReady) osm.current?.flyTo(p, 17);
    if (p) map.current?.animateToRegion({ latitude: p.lat, longitude: p.lng, latitudeDelta: 0.004, longitudeDelta: 0.004 }, 400);
  };

  const onRegion = (r: Region) => setSpot({ lat: r.latitude, lng: r.longitude });
  const where = address === null ? s.findingAddress : [address.name, address.area].filter(Boolean).join(", ") || s.noAddress;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: c.background }}>
        <View style={{ flex: 1 }}>
          {!nativeMapsReady ? (
            <OsmMap ref={osm} center={start} zoom={16} onCenter={setSpot} accessibilityLabel={title} />
          ) : <MapView ref={map} style={StyleSheet.absoluteFill} mapType={mode} showsUserLocation toolbarEnabled={false}
            initialRegion={{ latitude: start.lat, longitude: start.lng, latitudeDelta: 0.008, longitudeDelta: 0.008 }}
            onRegionChangeComplete={onRegion} accessibilityLabel={title} />}
          {/* The pin's tip marks the centre of the map. */}
          <View pointerEvents="none" style={styles.pinWrap}>
            <Ionicons name="location" size={46} color={c.brand} style={styles.pin} />
          </View>
          <View style={[styles.top, { top: insets.top + space.sm }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={s.cancel} onPress={onClose} hitSlop={6}
              style={[styles.round, { backgroundColor: c.surface, borderColor: c.border }]}>
              <Ionicons name="arrow-back" size={22} color={c.text} />
            </Pressable>
            {nativeMapsReady ? <MapModeSwitch value={mode} onChange={setMode} /> : <View />}
            <Pressable accessibilityRole="button" accessibilityLabel={s.goToMe} onPress={() => void goToMe()} hitSlop={6}
              style={[styles.round, { backgroundColor: c.surface, borderColor: c.border }]}>
              <Ionicons name="locate" size={22} color={c.text} />
            </Pressable>
          </View>
        </View>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space.md, backgroundColor: c.surface, borderColor: c.border }]}>
          <Text style={[type.subheading, { color: c.text }]}>{title}</Text>
          <Text style={[type.small, { color: c.textMuted, marginTop: 2 }]}>{s.hint}</Text>
          <View style={[styles.address, { backgroundColor: c.brandSoft }]}>
            <Ionicons name="location-outline" size={18} color={c.brand} />
            <Text style={[type.small, { color: c.text, flex: 1 }]} numberOfLines={2}>{where}</Text>
          </View>
          <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginTop: space.md, marginBottom: space.xs }]}>{s.nameLabel}</Text>
          <TextInput accessibilityLabel={s.nameLabel} placeholder={s.namePlaceholder} placeholderTextColor={c.textMuted}
            value={name} onChangeText={setName} maxLength={100}
            style={[styles.input, type.body, { color: c.text, borderColor: c.border, backgroundColor: c.background }]} />
          <View style={{ marginTop: space.md }}>
            <Button label={s.use} onPress={() => onPick(pinnedPlace(spot, name, address ?? { name: null, area: null }, s.pinned))} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pinWrap: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  // Lift the icon by half its height so the point, not the middle, is on the spot.
  pin: { marginBottom: 46 },
  top: { position: "absolute", left: space.sm, right: space.sm, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  round: { width: 42, height: 42, borderRadius: 21, borderWidth: 1, alignItems: "center", justifyContent: "center",
    shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 3 },
  sheet: { borderTopWidth: 1, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingHorizontal: space.lg, paddingTop: space.lg },
  address: { flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.md, padding: space.sm, borderRadius: radius.md },
  input: { minHeight: minTouch, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md },
});
