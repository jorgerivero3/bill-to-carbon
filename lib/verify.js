// Deterministic checks on the AI's output, then the emissions math. Nothing here calls a model.
//
// The AI reads; this file decides. Every calculation input is either
//   - a value the AI quoted, re-checked token by token against the cited bill line, or
//   - derived here from verified bill text (unit, fuel, state, ZIP, grid region), with the AI's
//     own answer kept only as a cross-check.
//
// The result carries one of three report states:
//   verified     every required input passed, every applicable check passed
//   needs_review a number can be computed, but something needs a person (shown as provisional)
//   unable       a required input is missing, invalid, unsupported or unverified: no number
// "Verified" means it passed these internal checks. It is not third-party assurance.

import { EGRID, EGRID_SOURCE, GAS_KG_PER_THERM, GAS_SOURCE, LB_TO_KG, gridRegion, zipInfo, electricityKg, gasKg } from "./factors.js";
import { numericTokens, sameNumber, dateTokens, isIsoDate, dayNumber, unitsIn, normalizeUnit, UNIT_FUEL, stateZipTokens } from "./parse.js";

export const REVIEW_CONF = 0.8;
export const STATES = {
  verified: { label: "Verified", summary: "All required inputs were found on the bill and passed every applicable check." },
  needs_review: { label: "Needs review", summary: "A provisional number was calculated, but some inputs need a person to confirm them." },
  unable: { label: "Unable to calculate", summary: "A required input is missing, invalid, unsupported or couldn't be verified on the bill." },
};
export const VERIFIED_MEANING = "“Verified” means the inputs passed this tool's internal data checks against the bill. It is not independent third-party verification or assurance of emissions.";

const CALC_UNITS = { kWh: "electricity", therms: "natural_gas" };
const PERIOD_REVIEW_DAYS = [20, 40]; // typical monthly cycles; outside this a person should confirm
const PERIOD_MAX_DAYS = 100; // longer than this isn't a single billing period

// Labels that mark a number as something other than this period's usage.
const NOT_CURRENT_USAGE = /\b(last|prior|previous)\s+(year|month|period|bill)\b|\bsame\s+(month|period)\b|\baverage\b|\bavg\b|\bdaily\b|\bper\s+day\b|\b1[23][- ]month\b|\bhistory\b|\bhistorical\b|\byear[- ]to[- ]date\b|\bytd\b|\bannual\b|\b12[- ]mo\b/i;
const SERVICE_LABEL = /\bservice\s+(address|location|for|at|addr)\b|\bservice\s*:|\bpremises?\b|\blocation\s+of\s+service\b|\bservice\s+point\b/i;
const MAILING_LABEL = /\bremit\b|\bremittance\b|\bp\.?\s?o\.?\s+box\b|\bpost\s+office\s+box\b|\bmail(ing)?\s+(address|to|payments?)\b|\bsend\s+payments?\b|\bpayment\s+address\b|\bbilling\s+address\b|\bpayable\s+to\b/i;
const PO_BOX = /\bp\.?\s?o\.?\s+box\b|\bpost\s+office\s+box\b/i;

const lineOf = (layer, id) => layer.lines.find((l) => l.id === id);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Find every place the quote occurs on the cited line (or a neighbor, for values the text layer split
// across rows). Whitespace runs are flexible and case is ignored; everything else must match exactly.
function locateAll(field, layer) {
  if (!field || typeof field.quote !== "string" || !field.quote.trim() || !Number.isInteger(field.line)) return [];
  const re = new RegExp(field.quote.trim().split(/\s+/).map(escapeRe).join("\\s+"), "gi");
  const out = [];
  for (const id of [field.line, field.line - 1, field.line + 1]) {
    const l = lineOf(layer, id);
    if (l) for (const m of l.text.matchAll(re)) out.push({ line: l, index: m.index, text: m[0] });
  }
  return out;
}
const locate = (field, layer) => locateAll(field, layer)[0] || null;

// The text layer joins separate items with two spaces; a "segment" is one such item (a cell, a label+value).
function segmentAround(text, index) {
  let a = index, b = index;
  while (a > 0 && !/\s{2}$/.test(text.slice(0, a))) a--;
  while (b < text.length && !/^\s{2}/.test(text.slice(b))) b++;
  return { start: a, end: b, text: text.slice(a, b) };
}

const src = (l) => ({ line: l.id, box: l.box, page: l.page, conf: l.conf });
const base = (f) => ({ value: f?.value ?? null, quote: f?.quote ?? null, cited_line: f?.line ?? null, issues: [] });
const isMissing = (f) => !f || f.value === null || f.value === undefined || f.value === "";
const notFound = (out) => ({ ...out, status: "not_found", reason: "The quoted text isn't on the cited line of the bill." });

// ---------- field verifiers ----------

function verifyNumber(f, layer) {
  const out = base(f);
  if (isMissing(f)) return { ...out, status: "missing" };
  if (typeof f.value !== "number" || !Number.isFinite(f.value)) return { ...out, status: "invalid", reason: `“${f.value}” isn't a finite number.` };
  const hits = locateAll(f, layer);
  if (!hits.length) return notFound(out);
  // Tokenize the whole LINE and keep tokens whose digits sit inside the quoted span. A quote that cuts
  // a printed number ("486" out of "2,486", "1" out of "E-208815") therefore matches nothing.
  let first = null;
  for (const hit of hits) {
    const dates = dateTokens(hit.line.text);
    const tokens = numericTokens(hit.line.text).filter((t) =>
      t.coreStart >= hit.index && t.coreEnd <= hit.index + hit.text.length &&
      !dates.some((d) => t.coreStart < d.end && t.coreEnd > d.start));
    const tok = tokens.find((t) => sameNumber(t.value, f.value));
    if (tok) return { ...out, status: "ok", ...src(hit.line), token: tok.raw, decimals: tok.decimals, at: tok.start, atEnd: tok.end, evidence: [hit.line.id] };
    first ||= { hit, tokens };
  }
  const seen = first.tokens.map((t) => t.raw).join(", ");
  return { ...out, status: "mismatch", reason: `${f.value} isn't a number printed in the quote${seen ? ` (it shows ${seen})` : ""}.`, ...src(first.hit.line) };
}

function verifyText(f, layer) {
  const out = base(f);
  if (isMissing(f)) return { ...out, status: "missing" };
  const hit = locate(f, layer);
  if (!hit) return notFound(out);
  const words = (s) => String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const q = ` ${words(hit.text).join(" ")} `;
  if (!q.includes(` ${words(f.value).join(" ")} `)) return { ...out, status: "mismatch", reason: `“${f.value}” isn't what the quote says.`, ...src(hit.line) };
  return { ...out, status: "ok", ...src(hit.line), evidence: [hit.line.id] };
}

function verifyDate(f, layer) {
  const out = base(f);
  if (isMissing(f)) return { ...out, status: "missing" };
  if (!isIsoDate(f.value)) return { ...out, status: "invalid", reason: `“${f.value}” isn't a real calendar date.` };
  const hit = locate(f, layer);
  if (!hit) return notFound(out);
  // Dates are parsed on the whole line (so "Aug 15 – Sep 14, 2026" gives Aug 15 its year) and must overlap the quote.
  const lineDates = dateTokens(hit.line.text).filter((d) => d.start < hit.index + hit.text.length && d.end > hit.index);
  if (!lineDates.some((d) => d.iso === f.value)) {
    const seen = [...new Set(lineDates.map((d) => d.iso))].join(", ");
    return { ...out, status: "mismatch", reason: `${f.value} isn't a date in the quote${seen ? ` (it shows ${seen})` : ""}.`, ...src(hit.line) };
  }
  return { ...out, status: "ok", ...src(hit.line), evidence: [hit.line.id] };
}

// Usage: a strict number match, plus a unit read from the bill and a check that the label isn't a decoy.
function verifyUsage(f, layer) {
  const out = verifyNumber(f, layer);
  out.unit = null;
  out.ai_unit = f?.unit ?? null;
  if (out.status !== "ok") return out;
  const line = lineOf(layer, out.line);
  const seg = segmentAround(line.text, out.at);
  const label = line.text.slice(seg.start, out.at) + " " + (f.quote || "");
  if (/^[-−(]?\$/.test(out.token)) return { ...out, status: "invalid", reason: `${out.token} is a dollar amount, not energy usage.` };
  if (line.text.slice(out.atEnd).startsWith("%")) return { ...out, status: "invalid", reason: `${out.token}% is a percentage, not energy usage.` };
  if (NOT_CURRENT_USAGE.test(label)) {
    return { ...out, status: "invalid", reason: `This looks like historical or average usage (“${seg.text.trim()}”), not this billing period's total.` };
  }
  // Unit: right after the number in the same cell, else anywhere in that cell, else the line, else a header just above.
  const tokEnd = out.atEnd;
  const after = unitsIn(line.text.slice(tokEnd, seg.end))[0];
  const inSeg = unitsIn(seg.text), inLine = unitsIn(line.text);
  let unit = null, unitLine = line, unitWhere = "";
  const one = (list) => { const u = [...new Set(list.map((x) => x.unit))]; return u.length === 1 ? u[0] : u.length > 1 ? "ambiguous" : null; };
  if (after && line.text.slice(tokEnd, tokEnd + (after.start)).trim().length <= 1) (unit = after.unit), (unitWhere = "next to the number");
  else if (one(inSeg)) (unit = one(inSeg)), (unitWhere = "in the same cell");
  else if (one(inLine)) (unit = one(inLine)), (unitWhere = "on the same line");
  else {
    for (const id of [out.line - 1, out.line - 2, out.line - 3]) {
      const h = lineOf(layer, id);
      if (h && one(unitsIn(h.text))) { unit = one(unitsIn(h.text)); unitLine = h; unitWhere = "in the column header above"; break; }
    }
  }
  if (unit === "ambiguous") {
    out.issues.push({ level: "blocker", message: "More than one unit appears next to the usage, so the unit can't be confirmed." });
    return out;
  }
  if (!unit) {
    out.issues.push({ level: "blocker", message: "No unit (kWh, therms…) is printed with the usage." });
    return out;
  }
  out.unit = unit;
  out.unit_source = { ...src(unitLine), where: unitWhere };
  if (unitLine.id !== line.id) out.evidence.push(unitLine.id);
  return out;
}

function verifyAddress(f, layer) {
  const out = verifyText(f, layer);
  out.state = null; out.zip = null;
  if (out.status === "missing" || out.status === "not_found") return out;
  // A street address must be on the bill near the quote, word for word (not only the quote).
  if (out.status === "mismatch") {
    const hit = locate(f, layer);
    const window = [-2, -1, 0, 1, 2].map((d) => lineOf(layer, hit.line.id + d)).filter(Boolean);
    const words = String(f.value).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const hasWord = (text, w) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}([^\\p{L}\\p{N}]|$)`, "u").test(text.toLowerCase());
    const missing = words.filter((w) => !window.some((l) => hasWord(l.text, w)));
    if (missing.length) return { ...out, reason: `Parts of the address aren't on the bill near the quote: ${missing.join(", ")}.` };
    // Evidence: the quoted line plus any neighbor carrying part of the address (e.g. the street line).
    const extra = window.filter((l) => l.id !== hit.line.id && words.filter((w) => hasWord(l.text, w)).length >= 2).map((l) => l.id);
    Object.assign(out, { status: "ok", reason: undefined, evidence: [hit.line.id, ...extra] });
  }
  if (PO_BOX.test(f.value) || PO_BOX.test(f.quote)) {
    return { ...out, status: "invalid", reason: "A PO Box is a mailing address, not a place where energy is used." };
  }
  // State + ZIP come from the bill text, not from the AI's separate fields.
  const hit = locate(f, layer);
  const inQuote = stateZipTokens(hit.text);
  let sz = null, szLine = hit.line, fromQuote = true;
  if (inQuote.length > 1) {
    return { ...out, status: "invalid", reason: "The quote contains more than one state and ZIP." };
  } else if (inQuote.length === 1) sz = inQuote[0];
  else {
    fromQuote = false;
    for (const id of [hit.line.id, hit.line.id + 1, hit.line.id + 2]) {
      const l = lineOf(layer, id);
      const found = l ? stateZipTokens(l.text) : [];
      if (found.length > 1) return { ...out, status: "invalid", reason: `Line ${id} has more than one state and ZIP, so the service ZIP is ambiguous.` };
      if (found.length === 1) { sz = found[0]; szLine = l; break; }
    }
  }
  if (!sz) {
    out.issues.push({ level: "blocker", message: "No state and 5-digit ZIP were found with the service address." });
    return out;
  }
  out.state = sz.state; out.zip = sz.zip;
  out.zip_source = src(szLine);
  if (szLine.id !== out.line) out.evidence.push(szLine.id);
  if (!fromQuote) out.issues.push({ level: "review", message: `The ZIP ${sz.zip} was read from line ${szLine.id}, next to the quoted address; confirm it belongs to the service address.` });

  // Service vs mailing/remittance: the nearest labeled line at or above the ZIP decides.
  let verdict = null;
  for (let id = szLine.id; id >= Math.max(1, Math.min(szLine.id, out.line) - 4); id--) {
    const t = lineOf(layer, id)?.text || "";
    const svc = SERVICE_LABEL.test(t), mail = MAILING_LABEL.test(t);
    if (svc && mail) { verdict = "both"; break; }
    if (mail) { verdict = "mailing"; break; }
    if (svc) { verdict = "service"; break; }
  }
  if (verdict === "mailing") return { ...out, status: "invalid", reason: "This is a remittance or mailing address, not the service address." };
  if (verdict === "both") out.issues.push({ level: "review", message: "Service and mailing labels sit side by side here; confirm this is the service address." });
  if (!verdict) out.issues.push({ level: "review", message: "No “service address” label was found near this address; confirm it's where the energy was used." });

  // AI's separate state/ZIP are only a cross-check.
  const aiState = f.state ? String(f.state).toUpperCase().trim() : null;
  const aiZip = f.zip ? String(f.zip).trim().slice(0, 5) : null;
  if ((aiState && aiState !== sz.state) || (aiZip && aiZip !== sz.zip)) {
    out.issues.push({ level: "review", message: `The AI reported ${aiState || "?"} ${aiZip || "?"}, but the bill shows ${sz.state} ${sz.zip}. The bill's value is used.` });
  }
  out.ai_state = aiState; out.ai_zip = aiZip;
  const info = zipInfo(sz.zip);
  if (info?.state && info.state !== sz.state) {
    out.issues.push({ level: "review", message: `EPA's ZIP data places ${sz.zip} in ${info.state}, but the bill says ${sz.state}. Check for a misread ZIP.` });
  }
  return out;
}

function verifyMultiplier(f, layer) {
  if (typeof f === "number") return { ...base({ value: f }), status: f === 1 ? "assumed" : "not_found", reason: f === 1 ? undefined : "The multiplier wasn't quoted from the bill." };
  const out = verifyNumber(f, layer);
  if (out.status === "missing") return { ...out, value: 1, status: "assumed" };
  if (out.status === "ok" && !(out.value > 0)) return { ...out, status: "invalid", reason: "A meter multiplier must be positive." };
  return out;
}

// ---------- the report ----------

export function verify(fields, layer, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  fields = fields || {};
  const F = {
    utility: verifyText(fields.utility, layer),
    service_address: verifyAddress(fields.service_address, layer),
    period_start: verifyDate(fields.period_start, layer),
    period_end: verifyDate(fields.period_end, layer),
    usage: verifyUsage(fields.usage, layer),
    previous_read: verifyNumber(fields.previous_read, layer),
    current_read: verifyNumber(fields.current_read, layer),
    meter_multiplier: verifyMultiplier(fields.meter_multiplier, layer),
    rate_per_unit: verifyNumber(fields.rate_per_unit, layer),
    usage_charge: verifyNumber(fields.usage_charge, layer),
  };

  const issues = [];
  const add = (field, level, message) => issues.push({ field, level, message });
  const u = F.usage;

  // Usage can't be a meter reading.
  for (const r of ["previous_read", "current_read"]) {
    if (u.status === "ok" && F[r].status === "ok" && sameNumber(u.value, F[r].value) && !sameNumber(F.previous_read.value, F.current_read.value)) {
      Object.assign(u, { status: "invalid", reason: `The usage equals the ${label(r).toLowerCase()}, so a meter reading was taken for usage.` });
    }
  }

  // Fuel comes from the verified unit. The AI's fuel and unit are cross-checks.
  const fuel = u.unit ? UNIT_FUEL[u.unit] || "other" : null;
  const aiFuel = fields.fuel ?? null;
  const aiUnit = normalizeUnit(fields.usage?.unit);
  if (u.status === "ok" && u.unit) {
    if (aiUnit && aiUnit !== u.unit) add("usage", "review", `The AI reported the unit as ${aiUnit}, but the bill shows ${u.unit}. The bill's unit is used.`);
    if (aiFuel && fuel && aiFuel !== fuel) add("usage", "review", `The AI classified this as ${pretty(aiFuel)}, but usage in ${u.unit} means ${pretty(fuel)}.`);
  }

  // Required vs optional fields.
  const required = ["usage", "period_start", "period_end", ...(fuel === "natural_gas" ? [] : ["service_address"])];
  for (const [n, f] of Object.entries(F)) {
    for (const i of f.issues || []) add(n, i.level, i.message);
    const req = required.includes(n);
    if (f.status === "missing") {
      if (req) add(n, "blocker", `${label(n)} wasn't found on the bill.`);
      else if (n === "utility" || n === "service_address") add(n, "review", `${label(n)} wasn't found on the bill.`);
    } else if (!["ok", "assumed"].includes(f.status)) {
      add(n, req ? "blocker" : "review", `${label(n)}: ${f.reason}`);
    } else if (f.status === "ok") {
      const low = (f.evidence || [f.line]).map((id) => lineOf(layer, id)).filter((l) => l && l.conf < REVIEW_CONF);
      for (const l of low) add(n, "review", `${label(n)} was read from a low-confidence area of the scan (line ${l.id}, ${Math.round(l.conf * 100)}% OCR confidence).`);
    }
  }

  // ---------- consistency checks (not_applicable when inputs are absent; never silently "passed") ----------
  const checks = [];
  const check = (name, status, detail) => checks.push({ name, status, pass: status === "pass", detail });

  // Billing period.
  const ps = F.period_start, pe = F.period_end;
  let period = null;
  if (ps.status === "ok" && pe.status === "ok") {
    const days = dayNumber(pe.value) - dayNumber(ps.value);
    period = { start: ps.value, end: pe.value, days };
    if (days <= 0) {
      check("Billing dates are in order", "fail", `Starts ${ps.value}, ends ${pe.value}`);
      add("period_end", "blocker", days === 0 ? "The billing period starts and ends on the same day." : "The billing period ends before it starts (dates reversed).");
    } else if (days > PERIOD_MAX_DAYS) {
      check("Billing dates are in order", "fail", `${ps.value} to ${pe.value} is ${days} days`);
      add("period_end", "blocker", `A ${days}-day span isn't a single billing period.`);
    } else {
      check("Billing dates are in order", "pass", `${ps.value} to ${pe.value}, ${days} days`);
      if (days < PERIOD_REVIEW_DAYS[0] || days > PERIOD_REVIEW_DAYS[1]) add("period_end", "review", `The billing period is ${days} days, which is unusual for a monthly bill.`);
      const printed = [ps.line, pe.line].map((id) => (lineOf(layer, id)?.text || "").match(/\(?\b(\d{1,3})\s*days?\b/i)).find(Boolean);
      if (printed) {
        const n = Number(printed[1]);
        const ok = n === days || n === days + 1;
        check("Day count matches the dates", ok ? "pass" : "fail", `Bill says ${n} days; dates span ${days} (${days + 1} inclusive)`);
        if (!ok) add("period_end", "review", `The bill says ${n} days, but the dates span ${days}.`);
      } else check("Day count matches the dates", "not_applicable", "No day count printed next to the period");
      const today = Math.floor(now.getTime() / 86400000);
      if (dayNumber(pe.value) > today + 1) add("period_end", "review", `The billing period ends in the future (${pe.value}).`);
      if (+ps.value.slice(0, 4) < 2000) add("period_start", "review", `The billing period starts in ${ps.value.slice(0, 4)}.`);
    }
  } else check("Billing dates are in order", "not_applicable", "Billing period not verified");

  // Meter arithmetic.
  const prev = F.previous_read, curr = F.current_read, mult = F.meter_multiplier;
  if (u.status === "ok" && prev.status === "ok" && curr.status === "ok") {
    if (!["ok", "assumed"].includes(mult.status)) {
      check("Meter reads add up", "fail", "The meter multiplier on the bill couldn't be verified");
      add("meter_multiplier", "review", "Meter math can't be confirmed without a verified multiplier.");
    } else {
      const m = mult.value;
      let diff = curr.value - prev.value, rollover = false;
      if (diff < 0) {
        const digits = Math.max(String(Math.trunc(Math.abs(prev.value))).length, String(Math.trunc(Math.abs(curr.value))).length);
        diff += 10 ** digits; rollover = true;
      }
      const usage = diff * m;
      const tol = m * 10 ** -Math.max(prev.decimals, curr.decimals) + 0.5 * 10 ** -u.decimals;
      const ok = Math.abs(usage - u.value) <= tol;
      check("Meter reads add up", ok ? "pass" : "fail",
        `${fmt(curr.value)} − ${fmt(prev.value)}${rollover ? " (meter rolled over)" : ""}${m !== 1 ? ` × ${m}` : ""} = ${fmt(usage, u.decimals)}${mult.status === "assumed" ? " (multiplier not printed; 1 assumed)" : ""}, bill says ${fmt(u.value, u.decimals)}`);
      if (!ok) add("usage", "review", "The meter readings don't add up to the usage.");
      if (rollover) add("usage", "review", "The current read is lower than the previous read; a meter rollover was assumed.");
    }
  } else check("Meter reads add up", "not_applicable", prev.status === "missing" || curr.status === "missing" ? "Meter reads aren't on the bill" : "Usage or meter reads not verified");

  // Charge arithmetic.
  const r = F.rate_per_unit, c = F.usage_charge;
  if (u.status === "ok" && r.status === "ok" && c.status === "ok") {
    const calc = u.value * r.value;
    const tol = 0.01 + Math.abs(u.value) * 0.5 * 10 ** -r.decimals; // the printed rate's own rounding
    const ok = Math.abs(calc - c.value) <= tol;
    check("Charge matches rate × usage", ok ? "pass" : "fail", `${fmt(u.value, u.decimals)} × $${r.value} = $${fmt(calc, 2)}, bill says $${fmt(c.value, 2)}`);
    if (!ok) add("usage_charge", "review", "Rate × usage doesn't equal the charge on the bill.");
  } else check("Charge matches rate × usage", "not_applicable", r.status === "missing" || c.status === "missing" ? "No single rate and charge line on the bill" : "Rate, charge or usage not verified");

  // Fuel / unit compatibility.
  if (u.status === "ok" && u.unit) {
    const supported = CALC_UNITS[u.unit];
    check("Unit matches the fuel", supported ? "pass" : "fail", `${u.unit} → ${pretty(fuel)}`);
    if (!supported) add("usage", "blocker", `Usage in ${u.unit} isn't supported yet (kWh of electricity and therms of natural gas are).`);
  } else check("Unit matches the fuel", "not_applicable", "Usage unit not verified");

  // Geography.
  const sa = F.service_address;
  let region = null;
  if (fuel === "electricity") {
    if (sa.status === "ok" && sa.zip) {
      region = gridRegion(sa.zip);
      if (region.status === "unique") check("Grid region from ZIP", "pass", `${sa.zip} → ${region.code} (EPA Power Profiler)`);
      else if (region.status === "ambiguous") {
        check("Grid region from ZIP", "fail", `${sa.zip} is split between ${region.candidates.map((x) => x.code).join(" and ")}`);
        add("service_address", "review", `EPA lists ZIP ${sa.zip} in more than one grid region (${region.candidates.map((x) => `${x.code} ${x.name}`).join("; ")}). Confirm the region from the serving utility.`);
      } else {
        check("Grid region from ZIP", "fail", `${sa.zip} isn't in EPA's ZIP table`);
        add("service_address", "blocker", `ZIP ${sa.zip} isn't in EPA's Power Profiler ZIP table, so the grid region is unknown.`);
      }
    } else check("Grid region from ZIP", "not_applicable", "No verified service ZIP");
  }
  if (sa.status === "ok" && sa.zip) {
    const info = zipInfo(sa.zip);
    check("ZIP matches state", !info?.state ? "not_applicable" : info.state === sa.state ? "pass" : "fail",
      !info?.state ? `No EPA state record for ${sa.zip}` : `${sa.zip} is in ${info.state}; bill says ${sa.state}`);
  }

  // Sign of usage: negative net usage (net export, adjustments) is legitimate on a bill but isn't
  // location-based consumption, so it's surfaced explicitly instead of calculated.
  if (u.status === "ok" && u.value < 0) {
    add("usage", "blocker", `Net usage is negative (${fmt(u.value, u.decimals)} ${u.unit || ""}), which means exported energy or a billing adjustment. Location-based emissions need the energy delivered from the grid; enter that figure to calculate.`.replace(" )", ")"));
  }

  // ---------- state ----------
  const blockers = issues.filter((i) => i.level === "blocker");
  const reviews = issues.filter((i) => i.level === "review");
  const failed = checks.filter((x) => x.status === "fail");
  const state = blockers.length ? "unable" : reviews.length || failed.length ? "needs_review" : "verified";
  const emissions = calculate(state, fuel, u, region, blockers);

  const reqOk = required.every((n) => F[n].status === "ok");
  const extraction = {
    status: reqOk ? "complete" : required.some((n) => F[n].status === "ok") ? "partial" : "failed",
    verified: Object.entries(F).filter(([, f]) => f.status === "ok").map(([n]) => n),
    unverified: Object.entries(F).filter(([, f]) => !["ok", "missing", "assumed"].includes(f.status)).map(([n]) => n),
    missing: Object.entries(F).filter(([, f]) => f.status === "missing").map(([n]) => n),
  };

  // Every line used as evidence, so the UI can highlight units and ZIPs read from other lines too.
  const evidence = {};
  for (const [n, f] of Object.entries(F)) for (const id of f.evidence || []) {
    const l = lineOf(layer, id);
    if (l) (evidence[n] ||= []).push(src(l));
  }

  return {
    state,
    state_label: STATES[state].label,
    summary: STATES[state].summary,
    verified_means: VERIFIED_MEANING,
    extraction,
    calculation: { status: emissions.status },
    derived: {
      fuel: { value: fuel, ai: aiFuel, from: "usage unit printed on the bill" },
      unit: { value: u.unit, ai: aiUnit, source: u.unit_source || null },
      state: { value: sa.state, ai: sa.ai_state ?? null, source: sa.zip_source || null },
      zip: { value: sa.zip, ai: sa.ai_zip ?? null, source: sa.zip_source || null },
      period,
      meter_multiplier: { value: ["ok", "assumed"].includes(mult.status) ? mult.value : null, assumed: mult.status === "assumed" },
    },
    fields: F,
    evidence,
    checks,
    issues,
    flags: [...blockers, ...reviews].map((i) => i.message), // plain strings, kept for older clients and logs
    emissions,
  };
}

function calculate(state, fuel, u, region, blockers) {
  if (state === "unable") return { ok: false, status: "not_calculated", reason: blockers[0].message };
  const provisional = state === "needs_review";
  const status = provisional ? "provisional" : "verified";
  if (fuel === "electricity") {
    const mwh = u.value / 1000;
    if (region.status === "ambiguous") {
      const candidates = region.candidates.map((cand) => ({ code: cand.code, name: cand.name, lbPerMWh: cand.lbPerMWh, kg: electricityKg(u.value, cand.code) }));
      const kgs = candidates.map((x) => x.kg);
      return {
        ok: true, status: "provisional", provisional: true, scope: "Scope 2 (location-based)", kg: null,
        range: { min: Math.min(...kgs), max: Math.max(...kgs) }, candidates,
        region: null, factor: { unit: "lb CO₂e per MWh", source: EGRID_SOURCE },
        formula: candidates.map((x) => `${x.code}: ${fmt(mwh, 3)} MWh × ${x.lbPerMWh} lb × ${LB_TO_KG} = ${fmt(x.kg)} kg CO₂e`).join("; "),
      };
    }
    const g = EGRID[region.code];
    const kg = electricityKg(u.value, region.code);
    return {
      ok: true, status, provisional, scope: "Scope 2 (location-based)", kg,
      region: { code: region.code, name: g.name, zip: region.zip, exact: true },
      factor: { value: g.lbPerMWh, unit: "lb CO₂e per MWh", source: EGRID_SOURCE },
      formula: `${fmt(mwh, 3)} MWh × ${g.lbPerMWh} lb/MWh × ${LB_TO_KG} kg/lb = ${fmt(kg, 1)} kg CO₂e`,
    };
  }
  const kg = gasKg(u.value);
  return {
    ok: true, status, provisional, scope: "Scope 1", kg, region: null,
    factor: { value: GAS_KG_PER_THERM, unit: "kg CO₂e per therm", source: GAS_SOURCE },
    formula: `${fmt(u.value, u.decimals)} therms × ${GAS_KG_PER_THERM} kg/therm = ${fmt(kg, 1)} kg CO₂e`,
  };
}

const LABELS = {
  utility: "Utility", service_address: "Service address", period_start: "Billing period start", period_end: "Billing period end",
  usage: "Usage", previous_read: "Previous read", current_read: "Current read", meter_multiplier: "Meter multiplier",
  rate_per_unit: "Rate", usage_charge: "Usage charge",
};
const label = (n) => LABELS[n] || n;
const pretty = (fuel) => ({ electricity: "electricity", natural_gas: "natural gas" })[fuel] || fuel || "unknown";
const fmt = (n, d = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
