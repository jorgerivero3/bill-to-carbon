// Deterministic checks on the AI's output, then the emissions math.
// Nothing here calls a model.

import { EGRID, EGRID_SOURCE, GAS_KG_PER_THERM, GAS_SOURCE, gridRegion, electricityKg, gasKg } from "./factors.js";

const REVIEW_CONF = 0.8;
const norm = (s) => String(s).toLowerCase().replace(/[\s ]+/g, " ").trim();
const digits = (s) => String(s).replace(/[^0-9.]/g, "").replace(/\.0+$/, "").replace(/^0+(?=\d)/, "");

// A quote passes if it appears in the cited line (or its neighbor, for values split across rows)
// and, for numbers, the number itself appears in the quote.
export function checkQuote(field, layer) {
  if (!field || field.value === null || field.value === undefined) return { status: "missing" };
  const cand = [field.line, field.line - 1, field.line + 1]
    .map((id) => layer.lines.find((l) => l.id === id))
    .filter(Boolean);
  const hit = cand.find((l) => field.quote && norm(l.text).includes(norm(field.quote)));
  if (!hit) return { status: "not_found", reason: "The quoted text isn't on the cited line." };
  if (typeof field.value === "number") {
    const qd = norm(field.quote).replace(/,/g, "");
    const v = String(field.value);
    const vInt = String(Math.round(field.value));
    if (!qd.includes(v) && !qd.includes(vInt) && !digits(qd).includes(digits(v))) {
      return { status: "mismatch", reason: `The value ${field.value} doesn't appear in the quote.` };
    }
  }
  return { status: "ok", line: hit.id, box: hit.box, page: hit.page, conf: hit.conf };
}

export function verify(fields, layer) {
  const names = ["utility", "service_address", "period_start", "period_end", "usage", "previous_read", "current_read", "rate_per_unit", "usage_charge"];
  const out = {};
  for (const n of names) {
    const f = fields[n];
    out[n] = { value: f?.value ?? null, quote: f?.quote ?? null, ...checkQuote(f, layer) };
  }
  out.service_address.state = fields.service_address?.state ?? null;
  out.service_address.zip = fields.service_address?.zip ?? null;
  out.usage.unit = fields.usage?.unit ?? null;

  const checks = [];
  const u = out.usage, prev = out.previous_read, curr = out.current_read;
  if (u.status === "ok" && prev.status === "ok" && curr.status === "ok") {
    const mult = fields.meter_multiplier || 1;
    const diff = (curr.value - prev.value) * mult;
    checks.push({
      name: "Meter reads add up",
      detail: `${fmt(curr.value)} − ${fmt(prev.value)}${mult !== 1 ? ` × ${mult}` : ""} = ${fmt(diff)}, bill says ${fmt(u.value)}`,
      pass: Math.abs(diff - u.value) <= Math.max(1, u.value * 0.005),
    });
  }
  const r = out.rate_per_unit, c = out.usage_charge;
  if (u.status === "ok" && r.status === "ok" && c.status === "ok") {
    const calc = u.value * r.value;
    checks.push({
      name: "Charge matches rate × usage",
      detail: `${fmt(u.value)} × $${r.value} = $${fmt(calc, 2)}, bill says $${fmt(c.value, 2)}`,
      pass: Math.abs(calc - c.value) <= Math.max(0.05, c.value * 0.01),
    });
  }

  // Review flags: anything a person should confirm before the report is sent.
  const flags = [];
  for (const n of ["utility", "service_address", "period_start", "period_end", "usage"]) {
    const f = out[n];
    if (f.status === "missing") flags.push(`${label(n)} wasn't found on the bill.`);
    else if (f.status !== "ok") flags.push(`${label(n)}: ${f.reason}`);
    else if (f.conf < REVIEW_CONF) flags.push(`${label(n)} was read from a blurry area (${Math.round(f.conf * 100)}% OCR confidence).`);
  }
  for (const ch of checks) if (!ch.pass) flags.push(`Check failed — ${ch.name.toLowerCase()}: ${ch.detail}.`);

  return { fields: out, checks, flags, emissions: emissions(fields.fuel, out) };
}

function emissions(fuel, f) {
  const u = f.usage;
  if (u.status !== "ok") return { ok: false, reason: "No verified usage to calculate from." };
  if (fuel === "electricity" && u.unit === "kWh") {
    const reg = gridRegion(f.service_address.state, f.service_address.zip);
    if (!reg) return { ok: false, reason: `Grid region for ${f.service_address.state || "this address"} isn't supported yet.` };
    const g = EGRID[reg.code];
    const kg = electricityKg(u.value, reg.code);
    return {
      ok: true, scope: "Scope 2 (location-based)", kg,
      region: { code: reg.code, name: g.name, exact: reg.exact, note: reg.note || null },
      factor: { value: g.lbPerMWh, unit: "lb CO₂e per MWh", source: EGRID_SOURCE },
      formula: `${fmt(u.value / 1000, 3)} MWh × ${g.lbPerMWh} lb ÷ 2.20462 = ${fmt(kg)} kg CO₂e`,
    };
  }
  if (fuel === "natural_gas" && u.unit === "therms") {
    const kg = gasKg(u.value);
    return {
      ok: true, scope: "Scope 1", kg, region: null,
      factor: { value: GAS_KG_PER_THERM, unit: "kg CO₂e per therm", source: GAS_SOURCE },
      formula: `${fmt(u.value)} therms × ${GAS_KG_PER_THERM} = ${fmt(kg)} kg CO₂e`,
    };
  }
  return { ok: false, reason: `Usage in ${u.unit || "unknown units"} for ${fuel} isn't supported yet (kWh electricity and therms of gas are).` };
}

const LABELS = { utility: "Utility", service_address: "Service address", period_start: "Billing period start", period_end: "Billing period end", usage: "Usage" };
const label = (n) => LABELS[n] || n;
const fmt = (n, d = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
