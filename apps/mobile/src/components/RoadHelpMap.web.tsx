import type { Point } from "../lib/location";
import type { RoadHelpListing } from "../lib/roadHelp";

/** The web preview has no native map; the list below shows every place with its distance. */
export function RoadHelpMap(_: { center: Point; rows: RoadHelpListing[]; height?: number }) {
  return null;
}
