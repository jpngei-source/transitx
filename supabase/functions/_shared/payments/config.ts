// Builds the payment provider from server secrets (Supabase Edge Function secrets).
// Nothing here is ever sent to a client.

import { DarajaProvider, type DarajaEnvironment } from "./mpesa-daraja.ts";

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Server secret ${name} is not set.`);
  return value;
}

/**
 * Reads an M-Pesa setting for the current environment. Live (production) values are kept under their
 * own names (MPESA_PROD_CONSUMER_KEY, ...) so sandbox and live keys can sit side by side, and going
 * live is one switch (MPESA_ENV=production) rather than overwriting keys.
 */
function mpesaSetting(name: string): string | undefined {
  const value = darajaEnvironment() === "production"
    ? Deno.env.get(`MPESA_PROD_${name}`)
    : Deno.env.get(`MPESA_${name}`);
  return value?.trim() || undefined;
}

function requiredSetting(name: string): string {
  const value = mpesaSetting(name);
  if (!value) {
    const prefix = darajaEnvironment() === "production" ? "MPESA_PROD_" : "MPESA_";
    throw new Error(`Server secret ${prefix}${name} is not set.`);
  }
  return value;
}

/**
 * Callback tokens that are accepted. MPESA_CALLBACK_TOKEN_NEXT, when set, is the token new payments
 * use; the older MPESA_CALLBACK_TOKEN is still accepted so payments already in flight can finish.
 * Remove the old one once it has been unused for a day.
 */
export function callbackTokens(): { current: string; accepted: string[] } {
  const next = Deno.env.get("MPESA_CALLBACK_TOKEN_NEXT")?.trim();
  const old = Deno.env.get("MPESA_CALLBACK_TOKEN")?.trim();
  const accepted = [next, old].filter((t): t is string => !!t && t.length >= 16);
  if (accepted.length === 0) throw new Error("Server secret MPESA_CALLBACK_TOKEN is not set.");
  return { current: accepted[0], accepted };
}

export function darajaEnvironment(): DarajaEnvironment {
  const env = Deno.env.get("MPESA_ENV") ?? "sandbox";
  if (env !== "sandbox" && env !== "production") throw new Error("MPESA_ENV must be sandbox or production.");
  return env;
}

type TransactionType = "CustomerPayBillOnline" | "CustomerBuyGoodsOnline";

// A till (MPESA_TILL_NUMBER set) is paid with Buy Goods at the till number and signed with the store
// number in MPESA_SHORTCODE. Without a till number the short code is a paybill and receives directly.
export function darajaPayee(): { receiver: string | undefined; transactionType: TransactionType } {
  const till = mpesaSetting("TILL_NUMBER");
  const explicit = Deno.env.get("MPESA_TRANSACTION_TYPE")?.trim() || undefined;
  if (explicit && explicit !== "CustomerPayBillOnline" && explicit !== "CustomerBuyGoodsOnline") {
    throw new Error("MPESA_TRANSACTION_TYPE must be CustomerPayBillOnline or CustomerBuyGoodsOnline.");
  }
  if (till && !/^\d{5,7}$/.test(till)) throw new Error("MPESA_TILL_NUMBER must be the till's 5 to 7 digits.");
  if (till && explicit === "CustomerPayBillOnline") {
    throw new Error("A till is paid with CustomerBuyGoodsOnline; unset MPESA_TRANSACTION_TYPE or MPESA_TILL_NUMBER.");
  }
  return {
    receiver: till,
    transactionType: (explicit as TransactionType | undefined) ?? (till ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline"),
  };
}

export function darajaFromEnv(): DarajaProvider {
  const callbackBase = required("MPESA_CALLBACK_BASE_URL").replace(/\/$/, "");
  return new DarajaProvider({
    environment: darajaEnvironment(),
    consumerKey: requiredSetting("CONSUMER_KEY"),
    consumerSecret: requiredSetting("CONSUMER_SECRET"),
    shortCode: requiredSetting("SHORTCODE"),
    passkey: requiredSetting("PASSKEY"),
    // The secret token in the path lets the callback function ignore requests from anyone else.
    callbackUrl: `${callbackBase}/${callbackTokens().current}`,
    ...darajaPayee(),
  });
}
