// Kenyan mobile numbers. Mirrors the server-side rule in the payments adapter.
// Returns E.164 (+2547XXXXXXXX / +2541XXXXXXXX) or null when the number is not valid.

export function toKenyanE164(input: string): string | null {
  const digits = input.replace(/[^\d]/g, "");
  let national: string;
  if (digits.startsWith("254")) national = digits.slice(3);
  else if (digits.startsWith("0")) national = digits.slice(1);
  else national = digits;
  return /^[17]\d{8}$/.test(national) ? `+254${national}` : null;
}

/** Formats +254712345678 as 0712 345 678 for display. */
export function displayKenyanPhone(e164: string): string {
  const national = e164.replace(/^\+?254/, "0");
  return national.length === 10 ? `${national.slice(0, 4)} ${national.slice(4, 7)} ${national.slice(7)}` : e164;
}
