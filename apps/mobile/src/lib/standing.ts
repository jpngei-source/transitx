// The signed-in person's account standing: automatic warnings, an administrator's decision, and an appeal.
// The checks themselves run on the server (see the abuse checks migration); the app only reads and appeals.

import { useCallback, useEffect, useState } from "react";
import type { AbuseRule } from "../i18n/en";
import { supabase } from "./supabase";

export { restrictedNow } from "./fees";

export type Standing = {
  warnings: { level: number; rule: AbuseRule; at: string }[];
  case_id: string | null;
  case_status: "open" | "restricted" | "dismissed" | "lifted" | null;
  restricted_until: string | null;
  decision_note: string | null;
  appeal_status: "none" | "pending" | "upheld" | "overturned" | null;
  appeal_note: string | null;
  can_appeal: boolean;
};

export function useStanding(userId: string | null) {
  const [standing, setStanding] = useState<Standing | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (!supabase || !userId) return;
    const { data, error } = await supabase.rpc("my_account_standing");
    const s = (data as Standing[] | null)?.[0];
    if (error || !s) return setFailed(true);
    setFailed(false);
    setStanding({ ...s, warnings: s.warnings ?? [] });
  }, [userId]);

  useEffect(() => { void reload(); }, [reload]);
  return { standing, failed, reload };
}
