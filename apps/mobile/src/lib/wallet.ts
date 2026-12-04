// The Sojona wallet: prepaid credit for connection fees. Money moves only on the server; the app reads
// the balance, starts M-Pesa top-ups and explains fee errors.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";

export type FeeService = "car" | "motorbike" | "tuktuk" | "ride_share" | "cargo" | "matatu";

export type Wallet = {
  balance_minor: number;
  currency: string;
  fees_enabled: boolean;
  topup_min_minor: number;
  topup_max_minor: number;
  fees: Record<FeeService, number>;
};

export type WalletEntry = {
  id: string;
  kind: "topup" | "connection_fee" | "fee_refund" | "adjustment";
  amount_minor: number;
  balance_after: number;
  reference: string;
  description: string;
  created_at: string;
};

/** The wallet, kept current: on mount, when the balance row changes, and when reload() is called. */
export function useWallet(userId: string | null) {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (!supabase || !userId) return;
    const { data, error } = await supabase.rpc("my_wallet");
    const w = (data as Wallet[] | null)?.[0];
    if (error || !w) return setFailed(true);
    setFailed(false);
    setWallet({ ...w, balance_minor: Number(w.balance_minor), topup_min_minor: Number(w.topup_min_minor),
      topup_max_minor: Number(w.topup_max_minor) });
  }, [userId]);

  useEffect(() => {
    if (!supabase || !userId) return;
    const client = supabase;
    void reload();
    const channel = client
      .channel(`wallet-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "wallets", filter: `user_id=eq.${userId}` }, () => void reload())
      .subscribe();
    return () => void client.removeChannel(channel);
  }, [userId, reload]);

  return { wallet, failed, reload };
}

/** What a fee failure means, from the hint the database attaches. */
export type FeeProblem = "own_short" | "other_short" | null;
export function feeProblem(error: { hint?: string | null } | null | undefined): FeeProblem {
  const hint = error?.hint ?? "";
  return hint === "own_short" || hint === "other_short" ? hint : null;
}

export class TopUpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Sends an M-Pesa prompt to the phone. The wallet is credited once Safaricom confirms the payment. */
export async function startTopUp(amountShillings: number, phone: string): Promise<{ intentId: string; message?: string }> {
  if (!supabase) throw new TopUpError("", 0);
  const { data, error } = await supabase.functions.invoke("mpesa-stk-push", { body: { amount: amountShillings, phone } });
  if (!error) return data as { intentId: string; message?: string };
  const response = (error as { context?: unknown }).context;
  if (response instanceof Response) {
    let payload: { error?: string } = {};
    try {
      payload = await response.json();
    } catch {
      // not JSON
    }
    throw new TopUpError(payload.error ?? "", response.status);
  }
  throw new TopUpError("", 0);
}

/** Asks the server to re-check pending top-ups with Safaricom (for when a confirmation was slow). */
export async function recheckTopUps(): Promise<void> {
  if (!supabase) return;
  await supabase.functions.invoke("mpesa-reconcile", { body: {} }).catch(() => undefined);
}

/** The status of one top-up, as the user is allowed to see it. */
export async function topUpStatus(intentId: string): Promise<"pending" | "succeeded" | "failed" | "cancelled" | null> {
  if (!supabase) return null;
  const { data } = await supabase.from("payment_intents").select("status").eq("id", intentId).maybeSingle();
  return (data?.status as "pending" | "succeeded" | "failed" | "cancelled" | undefined) ?? null;
}

/** Whole shillings in the field, or null. */
export function parseShillings(text: string): number | null {
  const clean = text.replace(/[,\s]/g, "").replace(/^KES|^KSh/i, "");
  if (!/^\d{1,6}$/.test(clean)) return null;
  return Number(clean);
}
