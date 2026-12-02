// The verifier against real PDF text layers (sample bills) and synthetic OCR layers,
// with the AI's answer stubbed. Proves that wrong reads can't reach a "verified" total.
import test from "node:test";
import assert from "node:assert/strict";
import { verify, VERIFIED_MEANING } from "../lib/verify.js";
import { gridRegion } from "../lib/factors.js";
import { NOW, pdfLayer, ocrLayer, lineWith, clone } from "./_helpers.js";

const run = (fields, layer) => verify(fields, layer, { now: NOW });
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);
const has = (r, re, level) => r.issues.some((i) => re.test(i.message) && (!level || i.level === level));
const checkStatus = (r, name) => r.checks.find((c) => c.name === name)?.status;

// ---------------------------------------------------------------- warehouse sample (simple layout)
const wh = await pdfLayer("warehouse-el-paso");
const W = (s) => lineWith(wh, s);
const warehouse = () => ({
  fuel: "electricity",
  utility: { value: "Rio Grande Electric Cooperative", quote: "Rio Grande Electric Cooperative", line: W("Rio Grande") },
  service_address: { value: "9800 Gateway Blvd E, El Paso, TX 79927", quote: "9800 Gateway Blvd E, El Paso, TX 79927", line: W("Gateway"), state: "TX", zip: "79927" },
  period_start: { value: "2026-08-15", quote: "Aug 15, 2026", line: W("Billing period") },
  period_end: { value: "2026-09-14", quote: "Sep 14, 2026", line: W("Billing period") },
  usage: { value: 18640, unit: "kWh", quote: "Total usage: 18,640 kWh", line: W("Total usage") },
  previous_read: { value: 402118, quote: "Previous read: 402,118", line: W("Previous read") },
  current_read: { value: 420758, quote: "Current read: 420,758", line: W("Current read") },
  meter_multiplier: { value: null, quote: null, line: null },
  rate_per_unit: { value: 0.12, quote: "$0.12", line: W("Energy charge") },
  usage_charge: { value: 2236.8, quote: "$2,236.80", line: W("Energy charge") },
});

test("warehouse: a correct read is Verified, on the El Paso (AZNM) grid", () => {
  const r = run(warehouse(), wh);
  assert.equal(r.state, "verified");
  assert.deepEqual(r.issues, []);
  assert.ok(r.checks.every((c) => c.status === "pass" || c.status === "not_applicable"));
  assert.equal(checkStatus(r, "Meter reads add up"), "pass");
  assert.equal(checkStatus(r, "Charge matches rate × usage"), "pass");
  assert.equal(r.emissions.status, "verified");
  assert.equal(r.emissions.region.code, "AZNM");
  near(r.emissions.kg, 5970.801002196616);
  assert.equal(r.derived.zip.value, "79927");
  assert.equal(r.derived.fuel.value, "electricity");
  assert.ok(r.fields.usage.box.w > 0);
  assert.equal(r.extraction.status, "complete");
  assert.equal(r.verified_means, VERIFIED_MEANING);
  assert.match(VERIFIED_MEANING, /not independent third-party/);
});

test("hallucinated quote: rejected, unable to calculate", () => {
  const f = warehouse();
  f.usage.quote = "Usage this month 18,640 kWh";
  const r = run(f, wh);
  assert.equal(r.fields.usage.status, "not_found");
  assert.equal(r.state, "unable");
  assert.equal(r.emissions.ok, false);
  assert.equal(r.emissions.status, "not_calculated");
});

test("valid quote paired with an incorrect value: rejected", () => {
  const f = warehouse();
  f.usage.value = 16840; // digits transposed
  const r = run(f, wh);
  assert.equal(r.fields.usage.status, "mismatch");
  assert.equal(r.state, "unable");
});

test("partial numerical matches fail: 1864 or 640 against 18,640", () => {
  for (const [value, quote] of [[1864, "Total usage: 18,640 kWh"], [640, "640"], [8640, "8,640"]]) {
    const f = warehouse();
    f.usage.value = value;
    f.usage.quote = quote;
    const r = run(f, wh);
    assert.notEqual(r.fields.usage.status, "ok", `${value} / “${quote}”`);
    assert.equal(r.state, "unable");
  }
});

test("decimal mismatch fails: no rounded-integer fallback", () => {
  const f = warehouse();
  f.usage.value = 18640.4;
  assert.equal(run(f, wh).fields.usage.status, "mismatch");
  f.usage.value = 18639.6;
  assert.equal(run(f, wh).fields.usage.status, "mismatch");
});

test("unrelated numerical tokens on the cited line can't stand in for usage", () => {
  // A date's year
  let f = warehouse();
  Object.assign(f.usage, { value: 2026, quote: "Billing period: Aug 15, 2026 – Sep 14, 2026", line: W("Billing period") });
  assert.equal(run(f, wh).fields.usage.status, "mismatch");
  // The meter ID
  f = warehouse();
  Object.assign(f.usage, { value: 30871, quote: "Meter E-30871", line: W("Meter E-30871") });
  assert.equal(run(f, wh).fields.usage.status, "mismatch");
  // A dollar amount on the usage line
  f = warehouse();
  Object.assign(f.usage, { value: 0.12, quote: "Energy charge: 18,640 kWh x $0.12", line: W("Energy charge") });
  const r = run(f, wh);
  assert.equal(r.fields.usage.status, "invalid");
  assert.equal(r.state, "unable");
});

test("incorrect usage unit from the AI: bill's unit is used, report needs review", () => {
  const f = warehouse();
  f.usage.unit = "therms";
  const r = run(f, wh);
  assert.equal(r.derived.unit.value, "kWh");
  assert.equal(r.derived.unit.ai, "therms");
  assert.equal(r.state, "needs_review");
  assert.equal(r.emissions.status, "provisional");
  assert.ok(has(r, /unit as therms/, "review"));
});

test("incorrect fuel from the AI: fuel is derived from the unit, report needs review", () => {
  const f = warehouse();
  f.fuel = "natural_gas";
  const r = run(f, wh);
  assert.equal(r.derived.fuel.value, "electricity");
  assert.equal(r.emissions.scope, "Scope 2 (location-based)");
  assert.equal(r.state, "needs_review");
});

test("incorrect service ZIP from the AI: the ZIP printed in the quote decides the region", () => {
  const f = warehouse();
  f.service_address.zip = "79938";
  f.service_address.state = "NM";
  const r = run(f, wh);
  assert.equal(r.derived.zip.value, "79927");
  assert.equal(r.derived.state.value, "TX");
  assert.equal(r.emissions.region.code, "AZNM");
  assert.equal(r.state, "needs_review");
  assert.ok(has(r, /AI reported NM 79938/));
});

test("address metadata that doesn't match the bill is noted, but can't block or downgrade", () => {
  const f = warehouse();
  f.service_address.value = "9800 Gateway Blvd E, Austin, TX 79927";
  const r = run(f, wh);
  assert.equal(r.fields.service_address.status, "mismatch");
  assert.equal(r.state, "verified");
  assert.ok(r.issues.filter((i) => i.field === "service_address").every((i) => i.level === "info"));
  assert.ok(r.notes.some((n) => /Parts of the address/.test(n)));
});

test("invalid billing dates are rejected", () => {
  const f = warehouse();
  f.period_end.value = "2026-02-30";
  let r = run(f, wh);
  assert.equal(r.fields.period_end.status, "invalid");
  assert.equal(r.state, "unable");

  const g = warehouse();
  g.period_start.value = "2026-08-16"; // not what the quote says
  r = run(g, wh);
  assert.equal(r.fields.period_start.status, "mismatch");
  assert.equal(r.state, "unable");
});

test("reversed billing dates make the report unable to calculate", () => {
  const f = warehouse();
  [f.period_start, f.period_end] = [f.period_end, f.period_start];
  const r = run(f, wh);
  assert.equal(r.fields.period_start.status, "ok"); // each date is on the bill...
  assert.equal(checkStatus(r, "Billing dates are in order"), "fail"); // ...but not in order
  assert.ok(has(r, /reversed/, "blocker"));
  assert.equal(r.state, "unable");
});

test("missing optional fields: checks are not applicable, not passed", () => {
  const f = warehouse();
  for (const k of ["previous_read", "current_read", "rate_per_unit", "usage_charge"]) f[k] = { value: null, quote: null, line: null };
  delete f.meter_multiplier;
  const r = run(f, wh);
  assert.equal(r.state, "verified");
  assert.equal(checkStatus(r, "Meter reads add up"), "not_applicable");
  assert.equal(checkStatus(r, "Charge matches rate × usage"), "not_applicable");
  assert.ok(r.checks.filter((c) => c.status === "not_applicable").every((c) => c.pass === false));
});

test("missing required fields: unable to calculate", () => {
  for (const k of ["usage", "period_start", "period_end"]) {
    const f = warehouse();
    f[k] = { value: null, quote: null, line: null };
    const r = run(f, wh);
    assert.equal(r.state, "unable", k);
    assert.equal(r.extraction.status, "partial", k);
  }
});

test("electricity: a missing street address doesn't matter when the bill's service-labeled ZIP is there", () => {
  const f = warehouse();
  f.service_address = { value: null, quote: null, line: null };
  const r = run(f, wh);
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
  assert.equal(r.derived.zip.value, "79927");
  assert.match(r.derived.zip.basis, /service-address label/);
  assert.equal(r.emissions.region.code, "AZNM");
  assert.ok(r.notes.some((n) => /full service address wasn't read/.test(n)));
});

test("electricity: a quote of just the city/state/ZIP line is enough", () => {
  const f = warehouse();
  f.service_address = { value: "El Paso, TX 79927", quote: "El Paso, TX 79927", line: W("Gateway"), state: "TX", zip: "79927" };
  assert.equal(run(f, wh).state, "verified");
});

test("an AI with no output at all: unable, extraction failed", () => {
  const r = run({}, wh);
  assert.equal(r.state, "unable");
  assert.equal(r.extraction.status, "failed");
});

// ---------------------------------------------------------------- realistic El Paso bill (regression fixture)
const re = await pdfLayer("realistic-el-paso");
const R = (s) => lineWith(re, s);
const realistic = () => ({
  fuel: "electricity",
  utility: { value: "Franklin Ridge Power & Light", quote: "Franklin Ridge Power & Light", line: R("Franklin Ridge Power & Light") },
  service_address: { value: "4410 N Mesa St, Suite B, El Paso, TX 79902", quote: "El Paso, TX 79902", line: R("El Paso, TX 79902"), state: "TX", zip: "79902" },
  period_start: { value: "2026-09-19", quote: "Sep 19, 2026", line: R("Billing period") },
  period_end: { value: "2026-10-18", quote: "Oct 18, 2026", line: R("Billing period") },
  usage: { value: 2486, unit: "kWh", quote: "2,486", line: R("E-208815") },
  previous_read: { value: 61204, quote: "61,204", line: R("E-208815") },
  current_read: { value: 63690, quote: "63,690", line: R("E-208815") },
  meter_multiplier: { value: 1, quote: "1", line: R("E-208815") },
  rate_per_unit: { value: null, quote: null, line: null }, // tiered rates: no single rate
  usage_charge: { value: null, quote: null, line: null },
});

test("realistic El Paso: correct read is Verified at 2,486 kWh on AZNM ≈ 0.80 t", () => {
  const r = run(realistic(), re);
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
  assert.equal(r.derived.unit.value, "kWh");
  assert.equal(r.derived.unit.source.where, "in the column header above");
  assert.equal(checkStatus(r, "Meter reads add up"), "pass");
  assert.equal(checkStatus(r, "Day count matches the dates"), "pass");
  assert.equal(checkStatus(r, "Charge matches rate × usage"), "not_applicable");
  assert.equal(r.emissions.region.code, "AZNM");
  near(r.emissions.kg, 796.3203482543341);
  assert.equal((r.emissions.kg / 1000).toFixed(2), "0.80");
  assert.ok(r.evidence.usage.length === 2); // the number's line and the header with its unit
  // The address spans two lines; both are highlighted as evidence.
  assert.deepEqual(r.evidence.service_address.map((e) => e.line).sort((a, b) => a - b), [R("4410 N Mesa St"), R("El Paso, TX 79902")]);
});

test("realistic: a remit-to ZIP is never used as the service ZIP", () => {
  // The AI points at the remit-to address. The bill's service-labeled ZIP is used instead, and the
  // AI's mistake sends the report to review.
  for (const quote of ["PO Box 98105, Phoenix, AZ 85038-0105", "Phoenix, AZ 85038-0105"]) {
    const f = realistic();
    f.service_address = { value: quote, quote, line: R("PO Box 98105"), state: "AZ", zip: "85038" };
    const r = run(f, re);
    assert.equal(r.derived.zip.value, "79902", quote);
    assert.equal(r.emissions.region.code, "AZNM", quote);
    assert.equal(r.state, "needs_review", quote);
    assert.ok(has(r, /mailing or remit-to address \(ZIP 85038\)/, "review"), quote);
    assert.equal(r.issues.filter((i) => i.level === "review").length, 1, quote); // one mistake, one item
  }
});

test("a bill whose only ZIPs are mailing/remit-to addresses: unable for electricity", () => {
  const layer = ocrLayer(["Desert Sun Electric", "Remit to: PO Box 1, Phoenix, AZ 85001", "Billing period: Sep 1, 2026 – Sep 30, 2026", "Total usage: 1,000 kWh"]);
  const r = run({
    fuel: "electricity",
    service_address: { value: "Phoenix, AZ 85001", quote: "Phoenix, AZ 85001", line: 2, state: "AZ", zip: "85001" },
    period_start: { value: "2026-09-01", quote: "Sep 1, 2026", line: 3 },
    period_end: { value: "2026-09-30", quote: "Sep 30, 2026", line: 3 },
    usage: { value: 1000, unit: "kWh", quote: "Total usage: 1,000 kWh", line: 4 },
  }, layer);
  assert.equal(r.state, "unable");
  assert.equal(r.derived.zip.value, null);
  assert.ok(has(r, /only ZIP codes on the bill are on mailing or remit-to/, "blocker"));
});

test("realistic: historical usage mistaken for current usage", () => {
  for (const [value, quote] of [[1980, "Same month last year: 1,980 kWh"], [26666, "12-month total: 26,666 kWh"], [82.9, "Average daily use: 82.9 kWh"]]) {
    const f = realistic();
    f.usage = { value, unit: "kWh", quote, line: R("Same month last year") };
    const r = run(f, re);
    assert.equal(r.fields.usage.status, "invalid", quote);
    assert.equal(r.state, "unable", quote);
  }
});

test("realistic: a meter reading taken as usage is rejected", () => {
  const f = realistic();
  f.usage = { value: 61204, unit: "kWh", quote: "61,204", line: R("E-208815") };
  const r = run(f, re);
  assert.equal(r.fields.usage.status, "invalid");
  assert.equal(r.state, "unable");
});

test("realistic: the old 248-vs-2,486 and 12.5-vs-112.5 style mistakes fail", () => {
  const f = realistic();
  f.usage.value = 248;
  assert.equal(run(f, re).fields.usage.status, "mismatch");
  f.usage = { value: 248, unit: "kWh", quote: "2,48", line: R("E-208815") };
  assert.notEqual(run(f, re).fields.usage.status, "ok");
});

test("realistic: a wrong meter multiplier fails the meter arithmetic", () => {
  const f = realistic();
  f.meter_multiplier.value = 2;
  const r = run(f, re);
  assert.equal(r.fields.meter_multiplier.status, "mismatch");
  assert.equal(checkStatus(r, "Meter reads add up"), "fail");
  assert.equal(r.state, "needs_review");
});

// ---------------------------------------------------------------- gas sample
const gas = await pdfLayer("gas-el-paso");
const G = (s) => lineWith(gas, s);
test("gas: therms are Verified as Scope 1 with the GHG Hub factor", () => {
  const r = run({
    fuel: "natural_gas",
    utility: { value: "Franklin Mountain Gas", quote: "Franklin Mountain Gas", line: G("Franklin Mountain Gas") },
    service_address: { value: "5120 Doniphan Dr, El Paso, TX 79932", quote: "5120 Doniphan Dr, El Paso, TX 79932", line: G("Doniphan"), state: "TX", zip: "79932" },
    period_start: { value: "2026-09-03", quote: "Sep 3, 2026", line: G("Billing period") },
    period_end: { value: "2026-10-02", quote: "Oct 2, 2026", line: G("Billing period") },
    usage: { value: 1284, unit: "therms", quote: "Total usage: 1,284 therms", line: G("Total usage") },
    previous_read: { value: 7731, quote: "Previous read: 7,731", line: G("Previous read") },
    current_read: { value: 9015, quote: "Current read: 9,015", line: G("Current read") },
    rate_per_unit: { value: 0.8, quote: "$0.80", line: G("Gas supply") },
    usage_charge: { value: 1027.2, quote: "$1,027.20", line: G("Gas supply") },
  }, gas);
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
  assert.equal(r.emissions.scope, "Scope 1");
  near(r.emissions.kg, 6819.9018);
});

test("gas: address and geography are informational only", () => {
  const gasFields = () => ({
    fuel: "natural_gas",
    utility: { value: "Franklin Mountain Gas", quote: "Franklin Mountain Gas", line: G("Franklin Mountain Gas") },
    service_address: { value: "5120 Doniphan Dr, El Paso, TX 79932", quote: "5120 Doniphan Dr, El Paso, TX 79932", line: G("Doniphan"), state: "TX", zip: "79932" },
    period_start: { value: "2026-09-03", quote: "Sep 3, 2026", line: G("Billing period") },
    period_end: { value: "2026-10-02", quote: "Oct 2, 2026", line: G("Billing period") },
    usage: { value: 1284, unit: "therms", quote: "Total usage: 1,284 therms", line: G("Total usage") },
  });
  const variants = {
    missing: { value: null, quote: null, line: null },
    hallucinated: { value: "1 Fake Rd, El Paso, TX 79932", quote: "1 Fake Rd, El Paso, TX 79932", line: G("Doniphan") },
    "wrong words": { value: "5120 Doniphan Dr, Austin, TX 79932", quote: "5120 Doniphan Dr, El Paso, TX 79932", line: G("Doniphan") },
    "AI ZIP disagrees": { value: "5120 Doniphan Dr, El Paso, TX 79932", quote: "5120 Doniphan Dr, El Paso, TX 79932", line: G("Doniphan"), state: "NM", zip: "88001" },
    "remit-to": { value: "PO Box 1000, Sample City", quote: "PO Box 1000, Sample City, ST 00000", line: G("Remit to") },
  };
  for (const [name, sa] of Object.entries(variants)) {
    const f = gasFields();
    f.service_address = sa;
    const r = run(f, gas);
    assert.equal(r.state, "verified", `${name}: ${JSON.stringify(r.issues)}`);
    near(r.emissions.kg, 6819.9018);
    assert.ok(r.issues.every((i) => i.level === "info"), name);
  }
  // Geography is still reported when available.
  const r = run(gasFields(), gas);
  assert.equal(r.derived.zip.value, "79932");
  assert.equal(r.derived.zip.role, "info");
  // A gas bill with no ZIP at all, or a ZIP/state mismatch, is still verified.
  const layer = ocrLayer(["Mesa Gas", "Service address", "Las Cruces, NM 79902", "Billing period: Sep 1, 2026 – Sep 30, 2026", "Total usage: 50 therms"], { 3: 0.3 });
  const g = run({
    fuel: "natural_gas",
    service_address: { value: "Las Cruces, NM 79902", quote: "Las Cruces, NM 79902", line: 3 },
    period_start: { value: "2026-09-01", quote: "Sep 1, 2026", line: 4 },
    period_end: { value: "2026-09-30", quote: "Sep 30, 2026", line: 4 },
    usage: { value: 50, unit: "therms", quote: "Total usage: 50 therms", line: 5 },
  }, layer);
  assert.equal(g.state, "verified", JSON.stringify(g.issues));
  const zs = g.checks.find((c) => c.name === "ZIP matches state");
  assert.equal(zs.status, "fail");
  assert.equal(zs.informational, true);
  assert.ok(g.notes.some((n) => /places 79902 in TX/.test(n)));
});

// ---------------------------------------------------------------- synthetic OCR bills
function synthLines(o = {}) {
  return [
    "Desert Sun Electric",
    "Service address",
    "123 Main St",
    o.addr ?? "El Paso, TX 79902",
    o.period ?? "Billing period: Sep 1, 2026 – Sep 30, 2026",
    o.prev ?? "Previous read: 5,000",
    o.curr ?? "Current read: 6,000",
    o.usage ?? "Total usage: 1,000 kWh",
    o.charge ?? "Energy charge: 1,000 kWh x $0.10 = $100.00",
    "Remit to: PO Box 1, Phoenix, AZ 85001",
  ];
}
function synthFields(o = {}) {
  return {
    fuel: o.fuel ?? "electricity",
    utility: { value: "Desert Sun Electric", quote: "Desert Sun Electric", line: 1 },
    service_address: { value: `123 Main St, ${o.addrValue ?? "El Paso, TX 79902"}`, quote: o.addrValue ?? "El Paso, TX 79902", line: 4, state: o.state ?? "TX", zip: o.zip ?? "79902" },
    period_start: { value: "2026-09-01", quote: "Sep 1, 2026", line: 5 },
    period_end: { value: "2026-09-30", quote: "Sep 30, 2026", line: 5 },
    usage: { value: o.usage ?? 1000, unit: o.unit ?? "kWh", quote: o.usageQuote ?? "Total usage: 1,000 kWh", line: 8 },
    previous_read: { value: o.prev ?? 5000, quote: o.prevQuote ?? "Previous read: 5,000", line: 6 },
    current_read: { value: o.curr ?? 6000, quote: o.currQuote ?? "Current read: 6,000", line: 7 },
    rate_per_unit: { value: 0.1, quote: "$0.10", line: 9 },
    usage_charge: { value: o.charge ?? 100, quote: o.chargeQuote ?? "$100.00", line: 9 },
  };
}

test("synthetic baseline is Verified", () => {
  const r = run(synthFields(), ocrLayer(synthLines()));
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
});

test("failed meter arithmetic: needs review, provisional total", () => {
  const layer = ocrLayer(synthLines({ curr: "Current read: 6,100" }));
  const r = run(synthFields({ curr: 6100, currQuote: "Current read: 6,100" }), layer);
  assert.equal(checkStatus(r, "Meter reads add up"), "fail");
  assert.equal(r.state, "needs_review");
  assert.equal(r.emissions.status, "provisional");
  assert.equal(r.emissions.provisional, true);
});

test("failed charge arithmetic: needs review", () => {
  const layer = ocrLayer(synthLines({ charge: "Energy charge: 1,000 kWh x $0.10 = $112.00" }));
  const r = run(synthFields({ charge: 112, chargeQuote: "$112.00" }), layer);
  assert.equal(checkStatus(r, "Charge matches rate × usage"), "fail");
  assert.equal(r.state, "needs_review");
});

test("low-confidence OCR on a calculation input: needs review", () => {
  const layer = ocrLayer(synthLines(), { 8: 0.62 });
  const r = run(synthFields(), layer);
  assert.equal(r.state, "needs_review");
  assert.ok(has(r, /low-confidence.*62%/, "review"));
  assert.equal(r.emissions.status, "provisional");
});

test("ambiguous grid region: needs review, range shown, no single total", () => {
  const layer = ocrLayer(synthLines({ addr: "El Paso, TX 79938" }));
  const r = run(synthFields({ addrValue: "El Paso, TX 79938", zip: "79938" }), layer);
  assert.equal(r.state, "needs_review");
  assert.equal(r.emissions.status, "provisional");
  assert.equal(r.emissions.kg, null);
  assert.deepEqual(r.emissions.candidates.map((c) => c.code), ["AZNM", "ERCT"]);
  near(r.emissions.range.min, 1 * 706.189 * 0.45359237);
  near(r.emissions.range.max, 1 * 736.629 * 0.45359237);
  assert.ok(has(r, /more than one grid region/, "review"));
});

test("unsupported region (ZIP not in EPA's table): unable to calculate", () => {
  assert.equal(gridRegion("79900").status, "unknown");
  const layer = ocrLayer(synthLines({ addr: "El Paso, TX 79900" }));
  const r = run(synthFields({ addrValue: "El Paso, TX 79900", zip: "79900" }), layer);
  assert.equal(r.state, "unable");
  assert.match(r.emissions.reason, /isn't in EPA's Power Profiler ZIP table/);
});

test("ZIP that EPA places in another state: needs review", () => {
  const layer = ocrLayer(synthLines({ addr: "Las Cruces, NM 79902" }));
  const r = run(synthFields({ addrValue: "Las Cruces, NM 79902", state: "NM" }), layer);
  assert.equal(checkStatus(r, "ZIP matches state"), "fail");
  assert.equal(r.state, "needs_review");
});

test("no service-address label: fine when the quoted ZIP is the bill's only non-mailing ZIP", () => {
  const lines = synthLines();
  lines[1] = "Customer";
  const r = run(synthFields(), ocrLayer(lines));
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
  assert.match(r.derived.zip.basis, /no service-address label/);
});

test("no label and a second non-mailing ZIP on the bill: genuine ambiguity, needs review", () => {
  const lines = synthLines();
  lines[1] = "Customer";
  lines[0] = "Desert Sun Electric  100 Utility Way, El Paso, TX 79901";
  const r = run(synthFields(), ocrLayer(lines));
  assert.equal(r.state, "needs_review");
  assert.equal(r.derived.zip.value, "79902");
  assert.ok(has(r, /also shows ZIP 79901/, "review"));
});

test("alternative evidence: a labeled service ZIP is enough even if the AI read no address", () => {
  const lines = synthLines();
  lines[1] = "Customer";
  lines[2] = "Account 12345";
  lines[3] = "Service location ZIP: 79902";
  const f = synthFields();
  f.service_address = { value: null, quote: null, line: null };
  const r = run(f, ocrLayer(lines));
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
  assert.equal(r.derived.zip.value, "79902");
  assert.equal(r.derived.state.value, "TX");
  assert.equal(r.derived.state.from, "EPA ZIP data");
  assert.equal(r.checks.find((c) => c.name === "ZIP matches state").status, "not_applicable");
});

test("an unlabeled ZIP nobody quoted is used only with review", () => {
  const lines = synthLines();
  lines[1] = "Customer";
  const f = synthFields();
  f.service_address = { value: null, quote: null, line: null };
  const r = run(f, ocrLayer(lines));
  assert.equal(r.derived.zip.value, "79902");
  assert.equal(r.state, "needs_review");
});

test("two service-labeled ZIPs: review if the AI picked one, unable if it didn't", () => {
  const lines = [...synthLines(), "Service address  2 Elm St, Austin, TX 78741"];
  let r = run(synthFields(), ocrLayer(lines));
  assert.equal(r.state, "needs_review");
  assert.ok(has(r, /more than one service ZIP \(79902, 78741\)/, "review"));
  const f = synthFields();
  f.service_address = { value: null, quote: null, line: null };
  r = run(f, ocrLayer(lines));
  assert.equal(r.state, "unable");
});

test("no ZIP anywhere on an electric bill: unable", () => {
  const lines = synthLines({ addr: "El Paso, Texas" });
  lines[9] = "Remit to: Desert Sun Electric";
  const r = run(synthFields({ addrValue: "El Paso, Texas" }), ocrLayer(lines));
  assert.equal(r.state, "unable");
  assert.ok(has(r, /No ZIP code was found/, "blocker"));
});

test("low OCR confidence: matters on the ZIP line, not on street-address metadata", () => {
  let r = run(synthFields(), ocrLayer(synthLines(), { 3: 0.4 })); // street line
  assert.equal(r.state, "verified", JSON.stringify(r.issues));
  r = run(synthFields(), ocrLayer(synthLines(), { 4: 0.6 })); // city/state/ZIP line
  assert.equal(r.state, "needs_review");
  assert.ok(has(r, /Service ZIP was read from a low-confidence area/, "review"));
});

test("negative net usage is explained, not silently accepted or rejected", () => {
  const layer = ocrLayer(synthLines({ usage: "Net usage: -120 kWh", prev: "Previous read: n/a", curr: "Current read: n/a", charge: "Energy credit" }));
  const f = synthFields({ usage: -120, usageQuote: "Net usage: -120 kWh" });
  for (const k of ["previous_read", "current_read", "rate_per_unit", "usage_charge"]) f[k] = { value: null, quote: null, line: null };
  const r = run(f, layer);
  assert.equal(r.fields.usage.status, "ok"); // it IS what the bill says
  assert.equal(r.state, "unable");
  assert.match(r.emissions.reason, /negative.*exported energy or a billing adjustment/);
});

test("non-finite usage is invalid", () => {
  for (const v of [Infinity, NaN, "1,000"]) {
    const r = run(synthFields({ usage: v }), ocrLayer(synthLines()));
    assert.equal(r.fields.usage.status, "invalid", String(v));
    assert.equal(r.state, "unable");
  }
});

test("unsupported unit (CCF): unable to calculate, not misread as therms", () => {
  const layer = ocrLayer(synthLines({ usage: "Total usage: 52 CCF", prev: "Previous read: 1,000", curr: "Current read: 1,052", charge: "Gas delivery" }));
  const f = synthFields({ fuel: "natural_gas", usage: 52, unit: "therms", usageQuote: "Total usage: 52 CCF", prev: 1000, prevQuote: "Previous read: 1,000", curr: 1052, currQuote: "Current read: 1,052" });
  f.rate_per_unit = f.usage_charge = { value: null, quote: null, line: null };
  const r = run(f, layer);
  assert.equal(r.derived.unit.value, "CCF");
  assert.equal(r.state, "unable");
  assert.ok(has(r, /CCF isn't supported/, "blocker"));
});

test("usage with no unit anywhere nearby: unable", () => {
  const layer = ocrLayer(synthLines({ usage: "Total usage: 1,000", charge: "Energy charge: $100.00" }));
  const f = synthFields({ usageQuote: "Total usage: 1,000" });
  f.rate_per_unit = f.usage_charge = { value: null, quote: null, line: null };
  const r = run(f, layer);
  assert.equal(r.state, "unable");
  assert.ok(has(r, /No unit/, "blocker"));
});

test("billing period in the future or of unusual length: needs review", () => {
  const layer = ocrLayer(synthLines({ period: "Billing period: Dec 1, 2026 – Feb 1, 2027" }));
  const f = synthFields();
  f.period_start = { value: "2026-12-01", quote: "Dec 1, 2026", line: 5 };
  f.period_end = { value: "2027-02-01", quote: "Feb 1, 2027", line: 5 };
  const r = run(f, layer);
  assert.equal(r.state, "needs_review");
  assert.ok(has(r, /ends in the future/));
  assert.ok(has(r, /62 days/));
});

test("report-state assignment: blockers beat reviews, reviews beat verified", () => {
  // info only (utility name on a blurry line): still verified
  let r = run(synthFields(), ocrLayer(synthLines(), { 1: 0.5 }));
  assert.equal(r.state, "verified");
  assert.ok(r.issues.length && r.issues.every((i) => i.level === "info"));
  // review only
  r = run(synthFields(), ocrLayer(synthLines(), { 8: 0.5 }));
  assert.equal(r.state, "needs_review");
  assert.equal(r.issues.filter((i) => i.level === "blocker").length, 0);
  // review + blocker
  r = run({ ...synthFields(), usage: { value: 999, unit: "kWh", quote: "Total usage: 1,000 kWh", line: 8 } }, ocrLayer(synthLines(), { 6: 0.5 }));
  assert.equal(r.state, "unable");
  assert.equal(r.calculation.status, "not_calculated");
  assert.equal(r.emissions.kg, undefined);
  // nothing wrong
  r = run(synthFields(), ocrLayer(synthLines()));
  assert.equal(r.state, "verified");
  assert.equal(r.calculation.status, "verified");
});
