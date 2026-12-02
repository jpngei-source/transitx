/**
 * Payment provider abstraction.
 *
 * Every gateway (M-Pesa Daraja first, cards and other countries later) implements
 * this interface. Business code depends only on these types, never on a gateway.
 * Amounts are whole units of the currency's smallest denomination the gateway accepts
 * (for M-Pesa: whole Kenyan shillings, no cents).
 */

export type PaymentStatus = "pending" | "succeeded" | "failed" | "cancelled";

export interface CollectRequest {
  /** Our own payment intent id; used to reconcile the gateway's callback. */
  intentId: string;
  amount: number;
  currency: string;
  /** Payer phone number in any common local or international format. */
  payerPhone: string;
  /** Short reference shown to the payer (M-Pesa limit: 12 characters). */
  reference: string;
  description: string;
}

export interface CollectResult {
  /** Gateway id used to query status and match the callback. */
  providerRef: string;
  /** Message safe to show the customer, e.g. "Check your phone to enter your PIN". */
  customerMessage: string;
}

export interface StatusResult {
  status: PaymentStatus;
  providerRef: string;
  /** Gateway receipt number when the payment succeeded. */
  receipt?: string;
  amount?: number;
  payerPhone?: string;
  /** Raw gateway result description, for logs and support. */
  detail: string;
}

export interface PaymentProvider {
  readonly name: string;
  collect(req: CollectRequest): Promise<CollectResult>;
  /** Asks the gateway directly. The only trusted way to confirm a payment. */
  queryStatus(providerRef: string): Promise<StatusResult>;
  /** Parses an inbound callback body. Callers must still confirm via queryStatus. */
  parseCallback(body: unknown): StatusResult;
}

export class PaymentError extends Error {
  readonly detail?: unknown;
  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = "PaymentError";
    this.detail = detail;
  }
}
