// Records a payment result that has been confirmed with the provider (queryStatus).
// Shared by mpesa-callback and mpesa-reconcile so both apply exactly the same rules:
//   - only payments that are still pending change (replays and races change nothing),
//   - a "succeeded" result whose amount differs from ours is held for review, not paid.

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { StatusResult } from "./types.ts";

export interface PendingIntent {
  id: string;
  amount: number | string;
}

/** What the callback claimed, if anything. The reconcile job has no callback to go on. */
export interface CallbackClaim {
  amount?: number;
  receipt?: string;
}

export async function settleConfirmed(
  admin: SupabaseClient,
  intent: PendingIntent,
  confirmed: StatusResult,
  claim: CallbackClaim = {},
): Promise<StatusResult["status"]> {
  if (confirmed.status === "pending") return "pending";

  if (confirmed.status === "succeeded" && claim.amount !== undefined && claim.amount !== Number(intent.amount)) {
    console.error("mpesa amount mismatch", intent.id, claim.amount, intent.amount);
    await admin.from("payment_intents")
      .update({ status: "failed", status_detail: "Amount mismatch; held for review" })
      .eq("id", intent.id).eq("status", "pending");
    return "failed";
  }

  await admin
    .from("payment_intents")
    .update({
      status: confirmed.status,
      status_detail: confirmed.detail,
      provider_receipt: confirmed.status === "succeeded" ? (claim.receipt ?? confirmed.receipt ?? null) : null,
      confirmed_at: new Date().toISOString(),
    })
    .eq("id", intent.id)
    .eq("status", "pending");
  return confirmed.status;
}
