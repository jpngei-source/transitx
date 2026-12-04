/**
 * M-Pesa Daraja adapter: STK Push (Lipa Na M-Pesa Online) collection.
 *
 * Runs on the server only (Supabase Edge Functions). Credentials come from server
 * secrets and must never be bundled into the mobile app or the admin website.
 *
 * Daraja does not sign its callbacks, so a callback is treated only as a hint:
 * a payment is marked paid after queryStatus() confirms it with Safaricom.
 */

import {
  type CollectRequest,
  type CollectResult,
  PaymentError,
  type PaymentProvider,
  type PaymentStatus,
  type StatusResult,
} from "./types.ts";

export type DarajaEnvironment = "sandbox" | "production";

export interface DarajaConfig {
  environment: DarajaEnvironment;
  consumerKey: string;
  consumerSecret: string;
  /**
   * Business short code that signs the request (for a till, the store number).
   * Sandbox: Safaricom's published test short code.
   */
  shortCode: string;
  /**
   * Where the money goes. A paybill receives at its own short code, so this defaults to `shortCode`;
   * a Buy Goods till receives at its till number, which differs from its store number.
   */
  receiver?: string;
  /** Lipa Na M-Pesa Online passkey issued with the short code. */
  passkey: string;
  /** Public HTTPS URL of the mpesa-callback function, including its secret path token. */
  callbackUrl: string;
  transactionType?: "CustomerPayBillOnline" | "CustomerBuyGoodsOnline";
  /** Injected for tests; defaults to global fetch. */
  fetchFn?: typeof fetch;
  /** Injected for tests; defaults to the current time. */
  now?: () => Date;
  /** Injected for tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Waits before each retry when Daraja answers 429 (its "spike arrest" rate limit,
   * which the sandbox trips easily). Defaults to 2s, 4s, 8s.
   */
  rateLimitRetryDelaysMs?: number[];
}

const DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS = [2000, 4000, 8000];

const BASE_URLS: Record<DarajaEnvironment, string> = {
  sandbox: "https://sandbox.safaricom.co.ke",
  production: "https://api.safaricom.co.ke",
};

/** Converts 0712345678, 712345678, +254712345678, 254712345678 (and 01xx numbers) to 2547XXXXXXXX. */
export function normaliseKenyanPhone(input: string): string {
  const digits = input.replace(/[^\d]/g, "");
  let national: string;
  if (digits.startsWith("254")) national = digits.slice(3);
  else if (digits.startsWith("0")) national = digits.slice(1);
  else national = digits;
  if (!/^[17]\d{8}$/.test(national)) {
    throw new PaymentError("Enter a valid Kenyan mobile number, for example 0712 345 678.");
  }
  return `254${national}`;
}

/** Daraja timestamp: yyyyMMddHHmmss in East Africa Time (UTC+3, no daylight saving). */
export function darajaTimestamp(date: Date): string {
  const eat = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${eat.getUTCFullYear()}${p(eat.getUTCMonth() + 1)}${p(eat.getUTCDate())}` +
    `${p(eat.getUTCHours())}${p(eat.getUTCMinutes())}${p(eat.getUTCSeconds())}`
  );
}

export function stkPassword(shortCode: string, passkey: string, timestamp: string): string {
  return btoa(`${shortCode}${passkey}${timestamp}`);
}

/** Maps Daraja STK result codes to our statuses. Unknown non-zero codes are failures. */
export function statusFromResultCode(code: string | number): PaymentStatus {
  const c = String(code);
  if (c === "0") return "succeeded";
  if (c === "1032") return "cancelled"; // request cancelled by the customer
  return "failed"; // e.g. 1 insufficient funds, 1037 phone unreachable, 2001 wrong PIN
}

interface CallbackItem {
  Name: string;
  Value?: string | number;
}

export class DarajaProvider implements PaymentProvider {
  readonly name = "mpesa-daraja";
  private readonly base: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retryDelaysMs: number[];
  private token?: { value: string; expiresAt: number };
  private readonly cfg: DarajaConfig;

  constructor(cfg: DarajaConfig) {
    this.cfg = cfg;
    for (const key of ["consumerKey", "consumerSecret", "shortCode", "passkey", "callbackUrl"] as const) {
      if (!cfg[key]) throw new PaymentError(`Daraja configuration is missing ${key}.`);
    }
    if (!cfg.callbackUrl.startsWith("https://")) {
      throw new PaymentError("Daraja callback URL must use HTTPS.");
    }
    this.base = BASE_URLS[cfg.environment];
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.now = cfg.now ?? (() => new Date());
    this.sleep = cfg.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.retryDelaysMs = cfg.rateLimitRetryDelaysMs ?? DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS;
  }

  /**
   * fetch, retried after a pause while Daraja answers 429 (rate limited). A 429 means
   * Daraja refused the request without processing it, so repeating it is safe.
   * Returns the last response, which may still be a 429.
   */
  private async send(url: string, init: () => RequestInit): Promise<Response> {
    let res = await this.fetchFn(url, init());
    for (const delay of this.retryDelaysMs) {
      if (res.status !== 429) break;
      await res.body?.cancel();
      await this.sleep(delay);
      res = await this.fetchFn(url, init());
    }
    return res;
  }

  private async accessToken(): Promise<string> {
    const nowMs = this.now().getTime();
    if (this.token && this.token.expiresAt > nowMs + 60_000) return this.token.value;
    const res = await this.send(`${this.base}/oauth/v1/generate?grant_type=client_credentials`, () => ({
      headers: { Authorization: `Basic ${btoa(`${this.cfg.consumerKey}:${this.cfg.consumerSecret}`)}` },
    }));
    const body = await readJson(res);
    if (!res.ok || typeof body.access_token !== "string") {
      throw new PaymentError("Could not obtain an M-Pesa access token.", { status: res.status, body });
    }
    const ttlSeconds = Number(body.expires_in ?? 3599);
    this.token = { value: body.access_token, expiresAt: nowMs + ttlSeconds * 1000 };
    return this.token.value;
  }

  private async post(path: string, payload: Record<string, unknown>) {
    const token = await this.accessToken();
    const res = await this.send(`${this.base}${path}`, () => ({
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }));
    return { res, body: await readJson(res) };
  }

  async collect(req: CollectRequest): Promise<CollectResult> {
    if (req.currency !== "KES") throw new PaymentError("M-Pesa collects Kenyan shillings only.");
    if (!Number.isInteger(req.amount) || req.amount < 1) {
      throw new PaymentError("M-Pesa amounts must be whole shillings of at least 1.");
    }
    const phone = normaliseKenyanPhone(req.payerPhone);
    const timestamp = darajaTimestamp(this.now());
    const { res, body } = await this.post("/mpesa/stkpush/v1/processrequest", {
      BusinessShortCode: this.cfg.shortCode,
      Password: stkPassword(this.cfg.shortCode, this.cfg.passkey, timestamp),
      Timestamp: timestamp,
      TransactionType: this.cfg.transactionType ?? "CustomerPayBillOnline",
      Amount: req.amount,
      PartyA: phone,
      PartyB: this.cfg.receiver ?? this.cfg.shortCode,
      PhoneNumber: phone,
      CallBackURL: this.cfg.callbackUrl,
      AccountReference: req.reference.slice(0, 12),
      TransactionDesc: req.description.slice(0, 13) || "TransitX",
    });
    if (!res.ok || String(body.ResponseCode) !== "0" || typeof body.CheckoutRequestID !== "string") {
      throw new PaymentError(String(body.errorMessage ?? body.ResponseDescription ?? "M-Pesa request failed."), {
        status: res.status,
        body,
      });
    }
    return {
      providerRef: body.CheckoutRequestID,
      customerMessage: String(body.CustomerMessage ?? "Check your phone and enter your M-Pesa PIN."),
    };
  }

  async queryStatus(providerRef: string): Promise<StatusResult> {
    const timestamp = darajaTimestamp(this.now());
    const { res, body } = await this.post("/mpesa/stkpushquery/v1/query", {
      BusinessShortCode: this.cfg.shortCode,
      Password: stkPassword(this.cfg.shortCode, this.cfg.passkey, timestamp),
      Timestamp: timestamp,
      CheckoutRequestID: providerRef,
    });
    // While the customer has not yet answered, Daraja replies with an error such as
    // "The transaction is being processed". That is still pending, not a failure.
    if (body.ResultCode === undefined) {
      const msg = String(body.errorMessage ?? body.ResponseDescription ?? "Status not yet available");
      // Still rate limited after the retries: we learned nothing, so the payment stays
      // pending and is re-checked later (mpesa-reconcile) rather than reported as an error.
      if (res.status === 429) {
        return { status: "pending", providerRef, detail: "M-Pesa status check rate limited; will re-check." };
      }
      if (res.status >= 500 || /being processed/i.test(msg)) {
        return { status: "pending", providerRef, detail: msg };
      }
      throw new PaymentError("Could not query the M-Pesa payment status.", { status: res.status, body });
    }
    return {
      status: statusFromResultCode(body.ResultCode as string),
      providerRef,
      detail: String(body.ResultDesc ?? ""),
    };
  }

  parseCallback(raw: unknown): StatusResult {
    const cb = (raw as { Body?: { stkCallback?: Record<string, unknown> } })?.Body?.stkCallback;
    if (!cb || typeof cb.CheckoutRequestID !== "string" || cb.ResultCode === undefined) {
      throw new PaymentError("Unrecognised M-Pesa callback body.");
    }
    const items = ((cb.CallbackMetadata as { Item?: CallbackItem[] } | undefined)?.Item ?? []);
    const item = (name: string) => items.find((i) => i.Name === name)?.Value;
    const amount = item("Amount");
    const phone = item("PhoneNumber");
    const receipt = item("MpesaReceiptNumber");
    return {
      status: statusFromResultCode(cb.ResultCode as string),
      providerRef: cb.CheckoutRequestID,
      receipt: receipt === undefined ? undefined : String(receipt),
      amount: amount === undefined ? undefined : Number(amount),
      payerPhone: phone === undefined ? undefined : String(phone),
      detail: String(cb.ResultDesc ?? ""),
    };
  }
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}
