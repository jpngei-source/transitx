import { Platform } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";

// Google Maps on Android needs an API key in the installed app (Expo Go brings its own). A build made
// without GOOGLE_MAPS_API_KEY would crash when a map opens, so it shows the text summaries instead.
export const nativeMapsReady =
  Platform.OS !== "android" ||
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
  Constants.expoConfig?.extra?.googleMapsKeySet === true;
