import assert from "node:assert/strict";
import test from "node:test";
import { getLicenseReviewReasons } from "./license-policy.mjs";

test("does not flag common permissive licenses", () => {
  for (const license of ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "0BSD"]) {
    assert.deepEqual(getLicenseReviewReasons(license), [], license);
  }
});

test("flags LGPL and GPL family licenses for redistribution review", () => {
  assert.match(getLicenseReviewReasons("LGPL-3.0")[0], /Copyleft/);
  assert.match(getLicenseReviewReasons("LGPL-3.0-or-later")[0], /Copyleft/);
  assert.match(getLicenseReviewReasons("AGPL-3.0")[0], /Copyleft/);
});

test("flags MPL file-level obligations", () => {
  assert.match(getLicenseReviewReasons("MPL-2.0")[0], /modified covered files/);
});

test("flags attribution and unusual license expressions", () => {
  assert.match(getLicenseReviewReasons("CC-BY-4.0")[0], /Attribution/);
  assert.match(getLicenseReviewReasons("Python-2.0")[0], /notices and attribution/);
  assert.match(getLicenseReviewReasons("(MIT OR WTFPL)")[0], /alternative license/);
  assert.match(getLicenseReviewReasons("(AFL-2.1 OR BSD-3-Clause)")[0], /alternative license/);
});

test("flags missing license expressions", () => {
  assert.match(getLicenseReviewReasons("")[0], /Missing license/);
});
