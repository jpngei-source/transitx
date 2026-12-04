// Feature flags. A service whose workflow is not built yet is shown as "Coming soon" and
// cannot be tapped, so the app never presents a button that does nothing.

export const services = {
  rideSharing: false, // Phase 2
  publicTransport: false, // Phase 3
  onDemand: false, // Phase 3
  cargo: false, // Phase 4
} as const;

export const searchEnabled = services.rideSharing || services.publicTransport || services.onDemand;
