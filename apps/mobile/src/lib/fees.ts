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
