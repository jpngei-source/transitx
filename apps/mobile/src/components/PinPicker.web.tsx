import type { Place } from "../lib/rides";
import type { Point } from "../lib/location";

/** The web preview has no native map, so dropping a pin is offered only in the app. */
export const pinAvailable = false;
export function PinPicker(_: { visible: boolean; start: Point; title: string; onPick: (p: Place) => void; onClose: () => void }) {
  return null;
}
