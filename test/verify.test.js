// Runs the real text layer + verifier on a sample PDF, with the AI's answer stubbed,
// to prove the checks catch made-up values.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { textLayer } from "../lib/textlayer.js";
import { verify } from "../lib/verify.js";

const layer = await textLayer(fs.readFileSync("public/samples/warehouse-el-paso.pdf"), "application/pdf");
const find = (s) => layer.lines.find((l) => l.text.includes(s)).id;

const good = () => ({
  fuel: "electricity",
  utility: { value: "Rio Grande Electric Cooperative", quote: "Rio Grande Electric Cooperative", line: find("Rio Grande") },
  service_address: { value: "9800 Gateway Blvd E, El Paso, TX 79927", quote: "9800 Gateway Blvd E, El Paso, TX 79927", line: find("Gateway"), state: "TX", zip: "79927" },
  period_start: { value: "2026-08-15", quote: "Aug 15, 2026", line: find("Billing period") },
  period_end: { value: "2026-09-14", quote: "Sep 14, 2026", line: find("Billing period") },
  usage: { value: 18640, unit: "kWh", quote: "Total usage: 18,640 kWh", line: find("Total usage") },
  previous_read: { value: 402118, quote: "Previous read: 402,118", line: find("Previous read") },
  current_read: { value: 420758, quote: "Current read: 420,758", line: find("Current read") },
  rate_per_unit: { value: 0.12, quote: "$0.12", line: find("Energy charge") },
  usage_charge: { value: 2236.8, quote: "$2,236.80", line: find("Energy charge") },
});

test("correct read passes every check and uses the El Paso grid", () => {
  const r = verify(good(), layer);
  assert.deepEqual(r.flags, []);
  assert.ok(r.checks.every((c) => c.pass));
  assert.equal(r.emissions.region.code, "AZNM");
  assert.equal(Math.round(r.emissions.kg), Math.round((18.64 * 706.2) / 2.20462));
  assert.ok(r.fields.usage.box.w > 0);
});

test("a made-up quote is rejected", () => {
  const f = good();
  f.usage = { value: 18640, unit: "kWh", quote: "Usage this month 18,640 kWh", line: f.usage.line };
  const r = verify(f, layer);
  assert.equal(r.fields.usage.status, "not_found");
  assert.equal(r.emissions.ok, false);
});

test("a value that isn't in its quote is rejected", () => {
  const f = good();
  f.usage.value = 16840;
  assert.equal(verify(f, layer).fields.usage.status, "mismatch");
});

test("an unsupported grid region gives no number instead of a guess", () => {
  const f = good();
  f.service_address.state = "WA";
  const r = verify(f, layer);
  assert.equal(r.emissions.ok, false);
  assert.match(r.emissions.reason, /isn't supported/);
});
