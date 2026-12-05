// Online drivers around a point, refreshed every few seconds while a screen shows the map.

import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import type { Point } from "./location";
import type { NearDriver } from "./ondemand";
import type { VehicleClass } from "../i18n/en";

export function useDriversNear(point: Point | null, vehicleClass: VehicleClass | null, everyMs = 8000) {
  const [drivers, setDrivers] = useState<NearDriver[] | null>(null);
  const lat = point?.lat;
  const lng = point?.lng;

  useEffect(() => {
    if (!supabase || lat === undefined || lng === undefined) return setDrivers(null);
    const client = supabase;
    let active = true;
    const load = async () => {
      const { data, error } = await client.rpc("drivers_near", { p_lat: lat, p_lng: lng, p_class: vehicleClass });
      if (!active) return;
      setDrivers(error ? [] : (data as NearDriver[]));
    };
    void load();
    const timer = setInterval(() => void load(), everyMs);
    return () => { active = false; clearInterval(timer); };
  }, [lat, lng, vehicleClass, everyMs]);

  return drivers;
}
