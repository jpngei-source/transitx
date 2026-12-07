// Adds the settings that must not live in the repository to app.json at build time.
// Both come from EAS environment variables that James created on expo.dev:
//   GOOGLE_SERVICES_JSON  (File, Secret)   Firebase file that lets Android phones receive push alerts
//   GOOGLE_MAPS_API_KEY   (Secret)         Google Maps on Android in the installed app
// Expo Go and the web preview need neither, so they are left out when unset.
const fs = require("fs");

module.exports = ({ config }) => {
  const googleServices = process.env.GOOGLE_SERVICES_JSON || (fs.existsSync("./google-services.json") ? "./google-services.json" : undefined);
  const mapsKey = process.env.GOOGLE_MAPS_API_KEY;
  return {
    ...config,
    extra: { ...(config.extra ?? {}), googleMapsKeySet: !!mapsKey },
    android: {
      ...config.android,
      ...(googleServices ? { googleServicesFile: googleServices } : {}),
      ...(mapsKey ? { config: { ...(config.android?.config ?? {}), googleMaps: { apiKey: mapsKey } } } : {}),
    },
  };
};
