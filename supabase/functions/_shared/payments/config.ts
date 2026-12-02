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
    transactionType: (Deno.env.get("MPESA_TRANSACTION_TYPE") as "CustomerPayBillOnline" | "CustomerBuyGoodsOnline" | undefined) ??
      "CustomerPayBillOnline",
  });
}
