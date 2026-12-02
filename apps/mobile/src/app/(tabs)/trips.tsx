import { EmptyState, Screen } from "../../components/ui";
import { useI18n } from "../../i18n";

// Bookings arrive with ride sharing in Phase 2. Until then the list is honestly empty.
export default function Trips() {
  const { t } = useI18n();
  return (
    <Screen title={t.trips.title}>
      <EmptyState icon="receipt-outline" title={t.trips.empty} hint={t.trips.emptyHint} />
    </Screen>
  );
}
