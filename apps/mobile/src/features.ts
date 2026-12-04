// Feature flags. A service whose workflow is not built yet is shown as "Coming soon" and
// cannot be tapped, so the app never presents a button that does nothing.

export const services = {
  rideSharing: true, // Phase 2
  publicTransport: false, // Phase 3
  onDemand: true, // Phase 3: taxi, boda boda and tuk-tuk now
  cargo: true, // Phase 4: quotes, negotiation and return trips
} as const;

export const searchEnabled = services.rideSharing || services.publicTransport || services.onDemand;
