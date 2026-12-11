import { useEffect, useState } from "react";
import { Text } from "react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { Button, Loading, Notice, Screen } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useI18n } from "../../i18n";
import { usePlaces } from "../../lib/places";
import { savePlace, useSavedPlaces, type SavedKind } from "../../lib/savedPlaces";
import type { Place } from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";

// Save Home or Work once, so the Home screen can start a trip there in one tap.
export default function SetPlace() {
  const c = useColors();
  const { t } = useI18n();
  const h = t.home;
  const { kind: raw } = useLocalSearchParams<{ kind?: string }>();
  const kind: SavedKind = raw === "work" ? "work" : "home";
  const saved = useSavedPlaces();
  const { places, failed, reload } = usePlaces();
  const navigation = useNavigation();
  const [place, setPlace] = useState<Place | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { navigation.setOptions({ title: kind === "home" ? h.setHome : h.setWork }); }, [navigation, kind, h]);
  useEffect(() => { if (saved && !place) setPlace(saved[kind]); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={reload} />
      </Screen>
    );
  }
  if (!places || !saved) return <Loading />;

  const save = async (p: Place | null) => {
    setBusy(true);
    await savePlace(kind, p);
    setBusy(false);
    router.back();
  };

  return (
    <Screen>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{h.setPlaceHint}</Text>
      <PlacePicker label={kind === "home" ? h.homePlace : h.workPlace} value={place} onChange={setPlace} places={places} exact />
      <Button label={h.savePlace} disabled={!place} loading={busy} onPress={() => void save(place)} />
      {saved[kind] ? <Button variant="quiet" label={h.removePlace} onPress={() => void save(null)} /> : null}
    </Screen>
  );
}
