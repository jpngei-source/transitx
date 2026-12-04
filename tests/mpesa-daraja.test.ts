import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DarajaProvider,
  darajaTimestamp,
  normaliseKenyanPhone,
  statusFromResultCode,
  stkPassword,
} from "../supabase/functions/_shared/payments/mpesa-daraja.ts";
import { PaymentError } from "../supabase/functions/_shared/payments/types.ts";

// Placeholder values only. Real credentials live in server secrets, never in the repository.
const cfg = {
  environment: "sandbox" as const,
  consumerKey: "test-key",
  consumerSecret: "test-secret",
  shortCode: "600000",
  passkey: "test-passkey",
  callbackUrl: "https://example.supabase.co/functions/v1/mpesa-callback/token",
  now: () => new Date("2026-12-02T04:30:05Z"),
};

type Call = { url: string; init?: RequestInit };

function mockFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new Error(`Unexpected request to ${url}`);
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const tokenOk = { body: { access_token: "abc123", expires_in: "3599" } };

test("normalises Kenyan phone formats", () => {
  for (const input of ["0712345678", "712345678", "+254712345678", "254 712 345 678", "0712-345-678"]) {
    assert.equal(normaliseKenyanPhone(input), "254712345678");
  }
  assert.equal(normaliseKenyanPhone("0110123456"), "254110123456");
});

test("rejects invalid phone numbers", () => {
  for (const bad of ["", "12345", "0812345678", "07123456789", "+255712345678"]) {
    assert.throws(() => normaliseKenyanPhone(bad), PaymentError, bad);
  }
});

test("timestamp is East Africa Time (UTC+3)", () => {
  assert.equal(darajaTimestamp(new Date("2026-12-02T04:30:05Z")), "20261202073005");
  assert.equal(darajaTimestamp(new Date("2026-12-31T22:00:00Z")), "20270101010000");
});

test("password is base64 of shortcode + passkey + timestamp", () => {
  assert.equal(stkPassword("600000", "pk", "20261202073005"), btoa("600000pk20261202073005"));
});

test("result codes map to statuses", () => {
  assert.equal(statusFromResultCode(0), "succeeded");
  assert.equal(statusFromResultCode("0"), "succeeded");
  assert.equal(statusFromResultCode("1032"), "cancelled");
  assert.equal(statusFromResultCode("1"), "failed");
  assert.equal(statusFromResultCode("2001"), "failed");
});

test("collect sends a correct STK Push request", async () => {
  const { fn, calls } = mockFetch([
    tokenOk,
    {
      body: {
        MerchantRequestID: "m-1",
        CheckoutRequestID: "ws_CO_1",
        ResponseCode: "0",
        ResponseDescription: "Success. Request accepted for processing",
        CustomerMessage: "Success. Request accepted for processing",
      },
    },
  ]);
  const p = new DarajaProvider({ ...cfg, fetchFn: fn });
  const out = await p.collect({
    intentId: "pi_1",
    amount: 150,
    currency: "KES",
    payerPhone: "0712345678",
    reference: "TRANSITX-BOOKING-0001",
    description: "Seat booking Nairobi to Nakuru",
  });
  assert.equal(out.providerRef, "ws_CO_1");

  assert.match(calls[0].url, /^https:\/\/sandbox\.safaricom\.co\.ke\/oauth\/v1\/generate\?grant_type=client_credentials$/);
  assert.equal(
    (calls[0].init?.headers as Record<string, string>).Authorization,
    `Basic ${btoa("test-key:test-secret")}`,
  );
  assert.equal(calls[1].url, "https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest");
  assert.equal((calls[1].init?.headers as Record<string, string>).Authorization, "Bearer abc123");
  const sent = JSON.parse(String(calls[1].init?.body));
  assert.deepEqual(sent, {
    BusinessShortCode: "600000",
    Password: btoa("600000test-passkey20261202073005"),
    Timestamp: "20261202073005",
    TransactionType: "CustomerPayBillOnline",
    Amount: 150,
    PartyA: "254712345678",
    PartyB: "600000",
    PhoneNumber: "254712345678",
    CallBackURL: cfg.callbackUrl,
    AccountReference: "TRANSITX-BOO",
    TransactionDesc: "Seat booking ",
  });
});

test("access token is reused until it nears expiry", async () => {
  const stkOk = { body: { CheckoutRequestID: "x", ResponseCode: "0" } };
  const { fn, calls } = mockFetch([tokenOk, stkOk, stkOk]);
  const p = new DarajaProvider({ ...cfg, fetchFn: fn });
  const req = { intentId: "1", amount: 1, currency: "KES", payerPhone: "0712345678", reference: "r", description: "d" };
  await p.collect(req);
  await p.collect(req);
  assert.equal(calls.filter((c) => c.url.includes("/oauth/")).length, 1);
});

test("collect rejects non-shilling, fractional and zero amounts before calling Daraja", async () => {
  const { fn, calls } = mockFetch([]);
  const p = new DarajaProvider({ ...cfg, fetchFn: fn });
  const base = { intentId: "1", payerPhone: "0712345678", reference: "r", description: "d" };
  await assert.rejects(p.collect({ ...base, amount: 10, currency: "USD" }), PaymentError);
  await assert.rejects(p.collect({ ...base, amount: 10.5, currency: "KES" }), PaymentError);
  await assert.rejects(p.collect({ ...base, amount: 0, currency: "KES" }), PaymentError);
  assert.equal(calls.length, 0);
});

test("collect surfaces Daraja errors instead of pretending success", async () => {
  const { fn } = mockFetch([
    tokenOk,
    { status: 400, body: { requestId: "r", errorCode: "400.002.02", errorMessage: "Bad Request - Invalid PhoneNumber" } },
  ]);
  const p = new DarajaProvider({ ...cfg, fetchFn: fn });
  await assert.rejects(
    p.collect({ intentId: "1", amount: 5, currency: "KES", payerPhone: "0712345678", reference: "r", description: "d" }),
    /Invalid PhoneNumber/,
  );
});

test("queryStatus: processing is pending, result codes are mapped", async () => {
  const { fn } = mockFetch([
    tokenOk,
    { status: 500, body: { errorCode: "500.001.1001", errorMessage: "The transaction is being processed" } },
    { body: { ResponseCode: "0", ResultCode: "0", ResultDesc: "The service request is processed successfully." } },
    { body: { ResponseCode: "0", ResultCode: "1032", ResultDesc: "Request cancelled by user" } },
  ]);
  const p = new DarajaProvider({ ...cfg, fetchFn: fn });
  assert.equal((await p.queryStatus("ws_CO_1")).status, "pending");
  assert.equal((await p.queryStatus("ws_CO_1")).status, "succeeded");
  assert.equal((await p.queryStatus("ws_CO_1")).status, "cancelled");
});

const spikeArrest = {
  status: 429,
  body: { fault: { faultstring: "Spike arrest violation", detail: { errorcode: "policies.ratelimit.SpikeArrestViolation" } } },
};

function recordingSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => { waits.push(ms); } };
}

test("queryStatus retries after a 429 and returns the real result", async () => {
  const { fn, calls } = mockFetch([
    tokenOk,
    spikeArrest,
    spikeArrest,
    { body: { ResponseCode: "0", ResultCode: "0", ResultDesc: "The service request is processed successfully." } },
  ]);
  const { waits, sleep } = recordingSleep();
  const p = new DarajaProvider({ ...cfg, fetchFn: fn, sleep, rateLimitRetryDelaysMs: [10, 20, 40] });
  const r = await p.queryStatus("ws_CO_1");
  assert.equal(r.status, "succeeded");
  assert.deepEqual(waits, [10, 20]);
  const queries = calls.filter((c) => c.url.endsWith("/stkpushquery/v1/query"));
  assert.equal(queries.length, 3);
  // Every retry repeats the identical request.
  assert.equal(new Set(queries.map((q) => String(q.init?.body))).size, 1);
});

test("queryStatus still rate limited after all retries is pending, not an error", async () => {
  const { fn, calls } = mockFetch([tokenOk, spikeArrest, spikeArrest, spikeArrest, spikeArrest]);
  const { waits, sleep } = recordingSleep();
  const p = new DarajaProvider({ ...cfg, fetchFn: fn, sleep, rateLimitRetryDelaysMs: [10, 20, 40] });
  const r = await p.queryStatus("ws_CO_1");
  assert.equal(r.status, "pending");
  assert.match(r.detail, /rate limited/);
  assert.deepEqual(waits, [10, 20, 40]);
  assert.equal(calls.length, 5); // token + first try + 3 retries, then it stops
});

test("a rate-limited access token request is retried too", async () => {
  const { fn, calls } = mockFetch([
    spikeArrest,
    tokenOk,
    { body: { ResponseCode: "0", ResultCode: "1032", ResultDesc: "Request cancelled by user" } },
  ]);
  const { sleep } = recordingSleep();
  const p = new DarajaProvider({ ...cfg, fetchFn: fn, sleep, rateLimitRetryDelaysMs: [10] });
  assert.equal((await p.queryStatus("ws_CO_1")).status, "cancelled");
  assert.equal(calls.filter((c) => c.url.includes("/oauth/")).length, 2);
});

test("other query errors are still reported, without retrying", async () => {
  const { fn, calls } = mockFetch([tokenOk, { status: 400, body: { errorMessage: "Invalid CheckoutRequestID" } }]);
  const { waits, sleep } = recordingSleep();
  const p = new DarajaProvider({ ...cfg, fetchFn: fn, sleep });
  await assert.rejects(p.queryStatus("bad"), PaymentError);
  assert.deepEqual(waits, []);
  assert.equal(calls.length, 2);
});

test("collect retries a rate-limited STK Push", async () => {
  const { fn, calls } = mockFetch([tokenOk, spikeArrest, { body: { CheckoutRequestID: "ws_CO_9", ResponseCode: "0" } }]);
  const { sleep } = recordingSleep();
  const p = new DarajaProvider({ ...cfg, fetchFn: fn, sleep, rateLimitRetryDelaysMs: [10] });
  const out = await p.collect({ intentId: "1", amount: 1, currency: "KES", payerPhone: "0712345678", reference: "r", description: "d" });
  assert.equal(out.providerRef, "ws_CO_9");
  assert.equal(calls.filter((c) => c.url.endsWith("/processrequest")).length, 2);
});

test("parseCallback reads a successful callback", () => {
  const p = new DarajaProvider(cfg);
  const r = p.parseCallback({
    Body: {
      stkCallback: {
        MerchantRequestID: "m-1",
        CheckoutRequestID: "ws_CO_1",
        ResultCode: 0,
        ResultDesc: "The service request is processed successfully.",
        CallbackMetadata: {
          Item: [
            { Name: "Amount", Value: 150 },
            { Name: "MpesaReceiptNumber", Value: "TLK0ABCDEF" },
            { Name: "TransactionDate", Value: 20261202073100 },
            { Name: "PhoneNumber", Value: 254712345678 },
          ],
        },
      },
    },
  });
  assert.deepEqual(r, {
    status: "succeeded",
    providerRef: "ws_CO_1",
    receipt: "TLK0ABCDEF",
    amount: 150,
    payerPhone: "254712345678",
    detail: "The service request is processed successfully.",
  });
});

test("parseCallback reads a cancelled callback and rejects junk", () => {
  const p = new DarajaProvider(cfg);
  const r = p.parseCallback({
    Body: { stkCallback: { CheckoutRequestID: "ws_CO_2", ResultCode: 1032, ResultDesc: "Request cancelled by user" } },
  });
  assert.equal(r.status, "cancelled");
  assert.equal(r.receipt, undefined);
  assert.throws(() => p.parseCallback({ hello: "world" }), PaymentError);
});

test("configuration is validated", () => {
  assert.throws(() => new DarajaProvider({ ...cfg, consumerKey: "" }), /consumerKey/);
  assert.throws(() => new DarajaProvider({ ...cfg, callbackUrl: "http://insecure.example" }), /HTTPS/);
});

test("a Buy Goods till is signed with the store number and paid to the till number", async () => {
  const { fn, calls } = mockFetch([tokenOk, { body: { CheckoutRequestID: "ws_CO_2", ResponseCode: "0" } }]);
  const p = new DarajaProvider({
    ...cfg, shortCode: "1516350", receiver: "1480838", transactionType: "CustomerBuyGoodsOnline", fetchFn: fn,
  });
  await p.collect({ intentId: "1", amount: 200, currency: "KES", payerPhone: "0712345678", reference: "r", description: "d" });
  const sent = JSON.parse(String(calls[1].init?.body));
  assert.equal(sent.BusinessShortCode, "1516350");
  assert.equal(sent.Password, btoa("1516350test-passkey20261202073005"));
  assert.equal(sent.TransactionType, "CustomerBuyGoodsOnline");
  assert.equal(sent.PartyB, "1480838", "money goes to the till, not the store number");
});

test("server settings choose paybill or till", async () => {
  const { darajaPayee } = await import("../supabase/functions/_shared/payments/config.ts");
  const g = globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined } } };
  const saved = g.Deno;
  const withEnv = (env: Record<string, string>) => {
    g.Deno = { env: { get: (k) => env[k] } };
    return darajaPayee();
  };
  try {
    assert.deepEqual(withEnv({}), { receiver: undefined, transactionType: "CustomerPayBillOnline" });
    assert.deepEqual(withEnv({ MPESA_TRANSACTION_TYPE: "CustomerPayBillOnline", MPESA_TILL_NUMBER: "" }),
      { receiver: undefined, transactionType: "CustomerPayBillOnline" }, "existing paybill setups keep working");
    assert.deepEqual(withEnv({ MPESA_TILL_NUMBER: " 1480838 " }),
      { receiver: "1480838", transactionType: "CustomerBuyGoodsOnline" });
    assert.throws(() => withEnv({ MPESA_TILL_NUMBER: "1480838", MPESA_TRANSACTION_TYPE: "CustomerPayBillOnline" }), /Buy ?Goods/);
    assert.throws(() => withEnv({ MPESA_TILL_NUMBER: "0117815535" }), /5 to 7 digits/, "a phone number is not a till");
    assert.throws(() => withEnv({ MPESA_TRANSACTION_TYPE: "Paybill" }), /must be/);
  } finally {
    g.Deno = saved;
  }
});

test("live keys are kept apart from sandbox keys, and callback tokens can be rotated", async () => {
  const { darajaFromEnv, darajaPayee, callbackTokens } = await import("../supabase/functions/_shared/payments/config.ts");
  const g = globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined } } };
  const saved = g.Deno;
  const use = (env: Record<string, string>) => { g.Deno = { env: { get: (k) => env[k] } }; };
  const sandbox = {
    MPESA_CALLBACK_BASE_URL: "https://example.supabase.co/functions/v1/mpesa-callback",
    MPESA_CONSUMER_KEY: "sandbox-key", MPESA_CONSUMER_SECRET: "sandbox-secret", MPESA_SHORTCODE: "174379",
    MPESA_PASSKEY: "sandbox-passkey", MPESA_CALLBACK_TOKEN: "old-token-0123456789abcdef",
  };
  try {
    use(sandbox);
    assert.doesNotThrow(() => darajaFromEnv());
    assert.deepEqual(callbackTokens(), { current: "old-token-0123456789abcdef", accepted: ["old-token-0123456789abcdef"] });

    // Switching to production without the live keys fails loudly instead of using sandbox keys.
    use({ ...sandbox, MPESA_ENV: "production" });
    assert.throws(() => darajaFromEnv(), /MPESA_PROD_CONSUMER_KEY is not set/);

    use({ ...sandbox, MPESA_ENV: "production", MPESA_PROD_CONSUMER_KEY: "live-key", MPESA_PROD_CONSUMER_SECRET: "live-secret",
      MPESA_PROD_SHORTCODE: "1516350", MPESA_PROD_PASSKEY: "live-passkey", MPESA_PROD_TILL_NUMBER: "1480838",
      MPESA_TILL_NUMBER: "999999", MPESA_CALLBACK_TOKEN_NEXT: "new-token-fedcba9876543210" });
    assert.doesNotThrow(() => darajaFromEnv());
    assert.equal(darajaPayee().receiver, "1480838", "the live till, not the sandbox one");
    assert.deepEqual(callbackTokens(), {
      current: "new-token-fedcba9876543210", accepted: ["new-token-fedcba9876543210", "old-token-0123456789abcdef"],
    }, "new payments use the new token; the old one still works for payments in flight");

    use({ ...sandbox, MPESA_CALLBACK_TOKEN: "short" });
    assert.throws(() => callbackTokens(), /not set/, "a token too short to be secret is refused");
  } finally {
    g.Deno = saved;
  }
});
