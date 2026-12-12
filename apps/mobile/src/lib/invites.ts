import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";

export type MyInvites = {
  invite_code: string;
  download_url: string | null;
  reward_max_minor: number;
  joined: number;
  rewarded: number;
  earned_minor: number;
  invited_by: string | null;
  can_use_code: boolean;
};

/** The signed-in person's invite code and how many friends have joined with it. */
export function useMyInvites(userId: string | null) {
  const [invites, setInvites] = useState<MyInvites | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    if (!supabase || !userId) return;
    const { data, error } = await supabase.rpc("my_invites");
    if (error) return setFailed(true);
    const row = (data as MyInvites[] | null)?.[0];
    setFailed(false);
    setInvites(row ? { ...row, reward_max_minor: Number(row.reward_max_minor), earned_minor: Number(row.earned_minor),
      joined: Number(row.joined), rewarded: Number(row.rewarded) } : null);
  }, [userId]);
  useEffect(() => { void reload(); }, [reload]);
  return { invites, failed, reload };
}
