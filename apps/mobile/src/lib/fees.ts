// Pure helpers for wallet and fee screens (no network), so they can be unit tested.

/** What a fee failure means, from the hint the database attaches. */
export type FeeProblem = "own_short" | "other_short" | null;
export function feeProblem(error: { hint?: string | null } | null | undefined): FeeProblem {
  const hint = error?.hint ?? "";
  return hint === "own_short" || hint === "other_short" ? hint : null;
}

/** Whole shillings in the field, or null. */
export function parseShillings(text: string): number | null {
  const clean = text.replace(/[,\s]/g, "").replace(/^KES|^KSh/i, "");
  if (!/^\d{1,6}$/.test(clean)) return null;
  return Number(clean);
}

/**
 * Whether a failure means the account is restricted (see the abuse checks migration). The database
 * sends hint "restricted"; screens that kept only the message can pass that instead.
 */
export function isRestricted(error: { hint?: string | null; message?: string | null } | string | null | undefined): boolean {
  if (!error) return false;
  if (typeof error === "string") return /account is restricted/i.test(error);
  return error.hint === "restricted" || /account is restricted/i.test(error.message ?? "");
}

/** Restricted right now: a restriction whose end is still ahead. */
export function restrictedNow(s: { case_status: string | null; restricted_until: string | null } | null, now = Date.now()): boolean {
  return !!s && s.case_status === "restricted" && !!s.restricted_until && new Date(s.restricted_until).getTime() > now;
}
