import { Tabs } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Platform, type ColorValue } from "react-native";
import { useI18n } from "../../i18n";
import { useColors } from "../../theme/tokens";
import { useAuth } from "../../auth/AuthProvider";
import { useUnreadCount } from "../../lib/inbox";

type IconName = keyof typeof Ionicons.glyphMap;

const icon = (active: IconName, idle: IconName) =>
  ({ focused, color, size }: { focused: boolean; color: ColorValue; size: number }) => (
    <Ionicons name={focused ? active : idle} size={size} color={color as string} />
  );

// Four tabs hold the whole app. The mode (Travel / Drive & Earn) only changes what Home shows.
export default function TabsLayout() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const unread = useUnreadCount(session?.user.id ?? null);
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: c.brand,
        tabBarInactiveTintColor: c.textMuted,
        tabBarStyle: {
          backgroundColor: c.surface,
          borderTopColor: c.border,
          borderTopWidth: 0,
          shadowColor: "#0F1729", shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: -2 }, elevation: 8,
          ...(Platform.OS === "web" ? { height: 64, paddingBottom: 8 } : null),
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: "700" },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t.tabs.home, tabBarIcon: icon("home", "home-outline") }} />
      <Tabs.Screen name="trips" options={{ title: t.tabs.trips, tabBarIcon: icon("receipt", "receipt-outline") }} />
      <Tabs.Screen
        name="inbox"
        options={{
          title: t.tabs.inbox,
          tabBarIcon: icon("chatbubbles", "chatbubbles-outline"),
          tabBarBadge: unread > 0 ? (unread > 99 ? "99+" : unread) : undefined,
          tabBarBadgeStyle: { backgroundColor: c.danger, color: "#FFFFFF", fontSize: 11 },
        }}
      />
      <Tabs.Screen name="account" options={{ title: t.tabs.account, tabBarIcon: icon("person-circle", "person-circle-outline") }} />
    </Tabs>
  );
}
