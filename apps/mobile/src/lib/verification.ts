// Pure helpers for the verification flow. No imports, so they are unit-tested directly (tests/).

export type Requirement = {
  capability: string;
  document_type: string;
  label: string;
  why: string;
  mandatory: boolean;
  has_expiry: boolean;
  sort_order: number;
};

export type UploadedDocument = { document_type: string; expires_on: string | null };

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

/** File types the private storage bucket accepts (see the verification_storage migration). */
export const ACCEPTED_MIME_TYPES = ["image/jpeg", "image/png", "image/heic", "application/pdf"] as const;

/** Largest file the bucket accepts: 10 MB. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Normalises a picker's MIME type to one the bucket accepts, or null if it is not allowed. */
export function acceptedMime(mime: string | null | undefined, fileName?: string | null): string | null {
  let m = (mime ?? "").toLowerCase().trim();
  if (!m && fileName) {
    const ext = fileName.toLowerCase().split(".").pop() ?? "";
    m = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "heic" ? "image/heic" : ext === "pdf" ? "application/pdf" : "";
  }
  if (m === "image/jpg") m = "image/jpeg";
  return (ACCEPTED_MIME_TYPES as readonly string[]).includes(m) ? m : null;
}

/**
 * Object path inside the bucket. The first folder must be the user's id: storage policies only let
 * a user write and read under their own folder. A timestamp keeps each upload a new object, because
 * users may delete but not overwrite their files.
 */
export function storagePath(userId: string, submissionId: string, documentType: string, mime: string, now = Date.now()): string {
  const safeType = documentType.replace(/[^a-z0-9_]/gi, "_");
  return `${userId}/${submissionId}/${safeType}-${now}.${EXTENSIONS[mime] ?? "bin"}`;
}

/** Required documents not yet uploaded, in display order. */
export function missingRequired(requirements: Requirement[], uploaded: UploadedDocument[]): Requirement[] {
  const have = new Set(uploaded.map((d) => d.document_type));
  return requirements
    .filter((r) => r.mandatory && !have.has(r.document_type))
    .sort((a, b) => a.sort_order - b.sort_order);
}

/**
 * Parses an expiry date typed as DD/MM/YYYY (how dates are written in Kenya) or YYYY-MM-DD.
 * Returns YYYY-MM-DD, or null when the date is invalid or already in the past.
 */
export function parseExpiry(input: string, today = new Date()): string | null {
  const s = input.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (match) {
    d = Number(match[1]); m = Number(match[2]); y = Number(match[3]);
  } else if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) {
    y = Number(match[1]); m = Number(match[2]); d = Number(match[3]);
  } else {
    return null;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  if (date.getTime() < todayUtc) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Shows a stored YYYY-MM-DD date as DD/MM/YYYY. */
export function displayDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}
