import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptedMime, base64ToBytes, displayDate, MIN_FILE_BYTES, missingRequired, parseExpiry, storagePath, type Requirement,
} from "../apps/mobile/src/lib/verification.ts";

const req = (document_type: string, mandatory: boolean, sort_order: number): Requirement => ({
  capability: "share_private_journeys", document_type, label: document_type, why: "", mandatory, has_expiry: false, sort_order,
});

test("storage path starts with the user's folder, as the storage policies require", () => {
  const p = storagePath("user-1", "sub-9", "driving_licence", "image/jpeg", 1700000000000);
  assert.equal(p, "user-1/sub-9/driving_licence-1700000000000.jpg");
  assert.equal(p.split("/")[0], "user-1");
});

test("storage path strips characters that could escape the folder", () => {
  const p = storagePath("u", "s", "../../other", "application/pdf", 1);
  assert.equal(p, "u/s/______other-1.pdf");
});

test("only the file types the bucket accepts are allowed", () => {
  assert.equal(acceptedMime("image/jpeg"), "image/jpeg");
  assert.equal(acceptedMime("image/jpg"), "image/jpeg");
  assert.equal(acceptedMime("IMAGE/PNG"), "image/png");
  assert.equal(acceptedMime("application/pdf"), "application/pdf");
  assert.equal(acceptedMime("image/gif"), null);
  assert.equal(acceptedMime("application/msword"), null);
  assert.equal(acceptedMime(undefined, "licence.PDF"), "application/pdf");
  assert.equal(acceptedMime(null, "scan.jpeg"), "image/jpeg");
  assert.equal(acceptedMime(null, "notes.txt"), null);
});

test("missingRequired lists mandatory documents not yet uploaded, in order", () => {
  const reqs = [req("insurance", true, 3), req("licence", true, 1), req("goods_cover", false, 4), req("logbook", true, 2)];
  const missing = missingRequired(reqs, [{ document_type: "logbook", expires_on: null }]);
  assert.deepEqual(missing.map((r) => r.document_type), ["licence", "insurance"]);
  assert.equal(missingRequired(reqs, ["licence", "logbook", "insurance"].map((d) => ({ document_type: d, expires_on: null }))).length, 0);
});

test("parseExpiry accepts Kenyan and ISO formats and rejects invalid or past dates", () => {
  const today = new Date(2026, 11, 4);
  assert.equal(parseExpiry("31/12/2027", today), "2027-12-31");
  assert.equal(parseExpiry("1.3.2028", today), "2028-03-01");
  assert.equal(parseExpiry("2027-06-15", today), "2027-06-15");
  assert.equal(parseExpiry("04/12/2026", today), "2026-12-04", "today is still valid");
  assert.equal(parseExpiry("03/12/2026", today), null, "yesterday is past");
  assert.equal(parseExpiry("31/02/2027", today), null, "no 31 February");
  assert.equal(parseExpiry("12/31/2027", today), null, "month 31 is invalid");
  assert.equal(parseExpiry("", today), null);
  assert.equal(parseExpiry("next year", today), null);
});

test("displayDate shows DD/MM/YYYY", () => {
  assert.equal(displayDate("2027-12-31"), "31/12/2027");
  assert.equal(displayDate("2027-01-05T00:00:00+00:00"), "05/01/2027");
});

test("camera photos are decoded from base64 byte for byte", () => {
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 37 + 11) % 256);
  for (const n of [5000, 4999, 4998]) {
    const slice = bytes.slice(0, n);
    const decoded = base64ToBytes(Buffer.from(slice).toString("base64"));
    assert.deepEqual(Array.from(decoded), Array.from(slice), `length ${n}`);
  }
  assert.deepEqual(Array.from(base64ToBytes("data:image/jpeg;base64,/9j/4A==")), [0xff, 0xd8, 0xff, 0xe0], "a data URI prefix is ignored");
  assert.ok(base64ToBytes(Buffer.from(bytes).toString("base64")).byteLength >= MIN_FILE_BYTES);
  assert.ok(14 < MIN_FILE_BYTES, "the broken 14-byte uploads would now be refused");
});
