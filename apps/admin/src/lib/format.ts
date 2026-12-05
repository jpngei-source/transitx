export const CAPABILITY_LABELS: Record<string, string> = {
  identity: "Identity",
  share_private_journeys: "Share private journeys",
  drive_commercial_passengers: "Drive paying passengers",
  operate_public_transport: "Operate public transport",
  carry_cargo_for_hire: "Carry cargo",
  verified_business: "Verified business",
};

export const ROLE_LABELS: Record<string, string> = {
  platform_owner: "Platform owner",
  admin: "Administrator",
  reviewer: "Reviewer",
  support: "Support",
};

export const BADGE_LABELS: Record<string, string> = {
  basic: "Basic",
  contact_verified: "Contact verified",
  identity_verified: "Identity verified",
  provider_pending: "Verification pending",
  id_submitted: "ID added (quick start)",
  provider_verified: "Fully compliant",
};

const dateTime = new Intl.DateTimeFormat("en-KE", {
  day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi",
});
const dateOnly = new Intl.DateTimeFormat("en-KE", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Times are shown in East Africa Time, where Sojona operates first. */
export const formatDateTime = (iso: string | null | undefined) => (iso ? dateTime.format(new Date(iso)) : "—");
export const formatDate = (iso: string | null | undefined) => (iso ? dateOnly.format(new Date(iso.slice(0, 10))) : "—");

/** Phone as stored by Supabase Auth (2547XXXXXXXX), from 07XX..., +2547... or 2547... */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

export function displayPhone(p: string | null | undefined): string {
  if (!p) return "—";
  const d = p.replace(/\D/g, "");
  return d.startsWith("254") && d.length === 12 ? `0${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}` : p;
}
