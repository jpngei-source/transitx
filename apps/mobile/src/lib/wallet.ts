// The Sojona wallet: prepaid credit for connection fees. Money moves only on the server; the app reads
// the balance, starts M-Pesa top-ups and explains fee errors.

import { useCallback, useEffect, useState } from "react";
import { supabase, uniqueTopic } from "./supabase";

export { feeProblem, parseShillings, type FeeProblem } from "./fees";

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
  kind: "topup" | "connection_fee" | "fee_refund" | "adjustment" | "bonus" | "promo" | "referral";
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
      .channel(uniqueTopic(`wallet-${userId}`))
      .on("postgres_changes", { event: "*", schema: "public", table: "wallets", filter: `user_id=eq.${userId}` }, () => void reload())
      .subscribe();
    return () => void client.removeChannel(channel);
  }, [userId, reload]);

  return { wallet, failed, reload };
}

export class TopUpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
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

export type SendMoneyDetails = { enabled: boolean; number: string | null; name: string | null };
export type SendMoneyClaim = {
  id: string; amount_minor: number; code: string; status: "pending" | "succeeded" | "failed" | "cancelled"; detail: string | null; created_at: string;
};

/** Where to Send Money for a top-up, while the owner has it switched on. */
export async function sendMoneyDetails(): Promise<SendMoneyDetails> {
  if (!supabase) return { enabled: false, number: null, name: null };
  const { data } = await supabase.rpc("send_money_details");
  const row = (data as SendMoneyDetails[] | null)?.[0];
  return row ?? { enabled: false, number: null, name: null };
}

/** Tells Sojona about money sent by M-Pesa Send Money. An administrator checks it before it is credited. */
export async function claimSendMoney(amountShillings: number, code: string, phone: string): Promise<void> {
  if (!supabase) throw new TopUpError("", 0);
  const { error } = await supabase.rpc("claim_send_money_topup", { p_amount: amountShillings, p_code: code, p_phone: phone });
  if (error) throw new TopUpError(error.message, 400);
}

export async function mySendMoneyClaims(): Promise<SendMoneyClaim[]> {
  if (!supabase) return [];
  const { data } = await supabase.rpc("my_send_money_topups");
  return ((data as SendMoneyClaim[] | null) ?? []).map((c) => ({ ...c, amount_minor: Number(c.amount_minor) }));
}

/** M-Pesa transaction codes are 10 letters and numbers; people often type them in lower case or with spaces. */
export function cleanMpesaCode(input: string): string | null {
  const code = input.replace(/\s+/g, "").toUpperCase();
  return /^[A-Z0-9]{10}$/.test(code) ? code : null;
}

export type SignupBonus = { amount_minor: number; unlocked: boolean; unlock_topup_minor: number; topups_left: number; topups_total: number };

/** The top-up bonus: the first few qualifying top-ups (two today) are each doubled. */
export async function mySignupBonus(): Promise<SignupBonus | null> {
  if (!supabase) return null;
  const { data } = await supabase.rpc("my_signup_bonus");
  const row = (data as SignupBonus[] | null)?.[0];
  return row ? { ...row, amount_minor: Number(row.amount_minor), unlock_topup_minor: Number(row.unlock_topup_minor),
    topups_left: Number(row.topups_left ?? 0), topups_total: Number(row.topups_total ?? 1) } : null;
}

export type PromoResult = { ok: boolean; message: string | null; amount_minor: number; balance_minor: number };

/** Redeems a promo code. A wrong code comes back as ok: false with a message to show. */
export async function redeemPromo(code: string): Promise<PromoResult> {
  if (!supabase) throw new TopUpError("", 0);
  const { data, error } = await supabase.rpc("redeem_promo_code", { p_code: code });
  if (error) throw new TopUpError(error.message, 400);
  const row = (data as PromoResult[] | null)?.[0];
  if (!row) throw new TopUpError("", 0);
  return { ...row, amount_minor: Number(row.amount_minor), balance_minor: Number(row.balance_minor) };
}
