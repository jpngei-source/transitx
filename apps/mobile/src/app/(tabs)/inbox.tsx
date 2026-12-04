import { EmptyState, Screen } from "../../components/ui";
import { useI18n } from "../../i18n";

// Offers, booking updates and chat arrive with ride sharing in Phase 2.
export default function Inbox() {
  const { t } = useI18n();
  return (
    <Screen title={t.inbox.title}>
      <EmptyState icon="chatbubbles-outline" title={t.inbox.empty} hint={t.inbox.emptyHint} />
    </Screen>
  );
}
