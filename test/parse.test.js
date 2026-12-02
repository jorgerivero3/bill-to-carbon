// Numeric, date, unit and address-token parsing. Pure functions, no I/O.
import test from "node:test";
import assert from "node:assert/strict";
import { numericTokens, sameNumber, dateTokens, unitsIn, stateZipTokens, isIsoDate } from "../lib/parse.js";

const values = (s) => numericTokens(s).map((t) => t.value);

test("thousands separators parse as one number", () => {
  assert.deepEqual(values("Total usage: 2,486 kWh"), [2486]);
  assert.deepEqual(values("1,234,567.89"), [1234567.89]);
});

test("partial numbers are never tokens: 248 is not in 2,486 and 12.5 is not in 112.5", () => {
  assert.ok(!values("2,486").includes(248));
  assert.ok(!values("2,486").includes(486));
  assert.ok(!values("112.5 kWh").includes(12.5));
  assert.ok(!values("1248").includes(248));
});

test("malformed grouping is not read as a number", () => {
  assert.deepEqual(values("2,48"), []);
  assert.deepEqual(values("12,345,67"), []);
});

test("decimals keep their precision", () => {
  assert.deepEqual(values("$0.1124"), [0.1124]);
  assert.ok(sameNumber(values("12.50")[0], 12.5));
  assert.ok(!sameNumber(2486.4, 2486));
  assert.ok(!sameNumber(12.5, 12.51));
});

test("currency and negative formats", () => {
  assert.deepEqual(values("-$318.42"), [-318.42]);
  assert.deepEqual(values("$-318.42"), [-318.42]);
  assert.deepEqual(values("($318.42)"), [-318.42]);
  assert.deepEqual(values("$1,027.20 CR"), [-1027.2]);
  assert.deepEqual(values("Net usage −120 kWh"), [-120]);
  assert.deepEqual(values("Balance: -12.50"), [-12.5]);
});

test("hyphens inside identifiers are not minus signs, and IDs/phones/dates don't leak digits", () => {
  assert.deepEqual(values("E-208815"), []);
  assert.deepEqual(values("Small General Service (SGS-1)"), []);
  assert.deepEqual(values("1-800-555-0142"), []);
  assert.deepEqual(values("4471-0093-2218"), []);
  assert.deepEqual(values("10/18/2026"), []);
  assert.deepEqual(values("10:30"), []);
});

test("token positions separate core digits from sign and currency", () => {
  const [t] = numericTokens("Credit -$5.00");
  assert.equal(t.raw, "-$5.00");
  assert.equal("Credit -$5.00".slice(t.coreStart, t.coreEnd), "5.00");
});

test("dates: common bill formats, year inheritance and invalid dates", () => {
  const iso = (s) => dateTokens(s).map((d) => d.iso);
  assert.deepEqual(iso("Billing period: Sep 19, 2026 to Oct 18, 2026 (30 days)"), ["2026-09-19", "2026-10-18"]);
  assert.deepEqual(iso("Aug 15 – Sep 14, 2026"), ["2026-08-15", "2026-09-14"]);
  assert.deepEqual(iso("Dec 20 – Jan 19, 2027"), ["2026-12-20", "2027-01-19"]);
  assert.deepEqual(iso("09/19/2026 - 10/18/26"), ["2026-09-19", "2026-10-18"]);
  assert.deepEqual(iso("Sept 3rd, 2026"), ["2026-09-03"]);
  assert.deepEqual(iso("19 Sep 2026"), ["2026-09-19"]);
  assert.deepEqual(iso("Feb 30, 2026"), []);
  assert.ok(isIsoDate("2024-02-29"));
  assert.ok(!isIsoDate("2026-02-29"));
  assert.ok(!isIsoDate("2026-13-01"));
});

test("units and state/ZIP tokens", () => {
  assert.deepEqual(unitsIn("Meter  Previous  Current  kWh used").map((u) => u.unit), ["kWh"]);
  assert.deepEqual(unitsIn("1,284 therms").map((u) => u.unit), ["therms"]);
  assert.deepEqual(unitsIn("52 CCF").map((u) => u.unit), ["CCF"]);
  assert.deepEqual(stateZipTokens("El Paso, TX 79902").map((t) => [t.state, t.zip]), [["TX", "79902"]]);
  assert.deepEqual(stateZipTokens("Phoenix, AZ 85038-0105").map((t) => t.zip), ["85038"]);
  assert.deepEqual(stateZipTokens("Sample City, ST 00000"), []); // ST isn't a state
});
