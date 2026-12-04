// Builds the payment provider from server secrets (Supabase Edge Function secrets).
// Nothing here is ever sent to a client.

import { DarajaProvider, type DarajaEnvironment } from "./mpesa-daraja.ts";

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Server secret ${name} is not set.`);
  return value;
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
  const till = Deno.env.get("MPESA_TILL_NUMBER")?.trim() || undefined;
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
    consumerKey: required("MPESA_CONSUMER_KEY"),
    consumerSecret: required("MPESA_CONSUMER_SECRET"),
    shortCode: required("MPESA_SHORTCODE"),
    passkey: required("MPESA_PASSKEY"),
    // The secret token in the path lets the callback function ignore requests from anyone else.
    callbackUrl: `${callbackBase}/${required("MPESA_CALLBACK_TOKEN")}`,
    ...darajaPayee(),
  });
}
