import { test } from "node:test";
import assert from "node:assert/strict";
import { displayPhone, normalisePhone } from "../apps/admin/src/lib/format.ts";

test("admin search accepts Kenyan numbers in any common format", () => {
  for (const input of ["0712345678", "0712 345 678", "+254712345678", "254712345678", "712345678"]) {
    assert.equal(normalisePhone(input), "254712345678", input);
  }
  assert.equal(normalisePhone("0112345678"), "254112345678");
  assert.equal(normalisePhone("12345"), null);
  assert.equal(normalisePhone("0812345678"), null);
});

test("phones display in the local format", () => {
  assert.equal(displayPhone("254712345678"), "0712 345 678");
  assert.equal(displayPhone(null), "—");
});
