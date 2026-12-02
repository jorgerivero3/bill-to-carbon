// Deterministic parsers for bill text: numbers, dates, units, state/ZIP.
// Each returns tokens with their position in the source string, so a value can be tied
// to one specific token rather than to digits scattered across a line.

// ---------- numbers ----------
// A numeric token is either a correctly grouped thousands number (1,234,567.89) or a plain number (1234.5, .75).
// It may not touch other digits, commas-followed-by-digits, slashes (dates), colons (times) or
// hyphen-joined identifiers (E-30871, 1-800-555-0142, SGS-1), so "248" is never found inside "2,486" and "12.5" never inside "112.5".
const NUM_RE = /(?<![\d.,/:])(?<![\p{L}\d][-–])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\d/:])(?!,\d)(?!\.\d)(?![-–]\d)/gu;

export function numericTokens(text) {
  const s = String(text ?? "");
  const out = [];
  for (const m of s.matchAll(NUM_RE)) {
    const raw = m[0];
    let start = m.index, end = start + raw.length;
    let neg = false, currency = false, paren = false;
    let j = start - 1;
    const isSign = (c) => c === "-" || c === "−";
    const wordBefore = (k) => k >= 0 && /[\p{L}\p{N}]/u.test(s[k]);
    if (isSign(s[j]) && !wordBefore(j - 1)) { neg = true; start = j; j--; }
    if (s[j] === "$") {
      currency = true; start = j; j--;
      if (!neg && isSign(s[j]) && !wordBefore(j - 1)) { neg = true; start = j; j--; }
    }
    if (s[j] === "(") {
      const close = s.slice(end).match(/^\s?\)/);
      if (close) { paren = true; neg = true; start = j; end += close[0].length; }
    }
    const cr = s.slice(end).match(/^\s?CR\b/);
    if (cr) { neg = true; end += cr[0].length; }
    const abs = Number(raw.replace(/,/g, ""));
    const decimals = (raw.split(".")[1] || "").length;
    // start/end include sign, currency and parentheses; coreStart/coreEnd are the digits only.
    out.push({ value: neg ? -abs : abs, raw: s.slice(start, end), start, end, coreStart: m.index, coreEnd: m.index + raw.length, decimals, currency, negative: neg, accounting: paren });
  }
  return out;
}

// Strict numeric equality: same number to floating-point precision. No rounding, no digit concatenation.
export function sameNumber(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

// ---------- dates ----------
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const monthOf = (name) => MONTHS[name.toLowerCase().slice(0, 3)];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DATE_RES = [
  // Sep 19, 2026 · Sept 19 2026 · September 19 (year optional, inherited from the next date in a range)
  { re: new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?!\\d)`, "gi"), f: (m) => [m[3] ? Number(m[3]) : NaN, monthOf(m[1]), Number(m[2])] },
  // 19 Sep 2026
  { re: new RegExp(`\\b(\\d{1,2})\\s+${MONTH_RE},?\\s+(\\d{4})\\b`, "gi"), f: (m) => [Number(m[3]), monthOf(m[2]), Number(m[1])] },
  // 2026-09-19
  { re: /\b(\d{4})-(\d{2})-(\d{2})\b/g, f: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
  // 09/19/2026 · 9/19/26 · 09/19 (US month-first)
  { re: /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g, f: (m) => [m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : NaN, Number(m[1]), Number(m[2])] },
];

const iso = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export function validDate(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
export function isIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  return !!m && validDate(Number(m[1]), Number(m[2]), Number(m[3]));
}
export const dayNumber = (isoStr) => Date.UTC(+isoStr.slice(0, 4), +isoStr.slice(5, 7) - 1, +isoStr.slice(8, 10)) / 86400000;

// Returns real calendar dates found in text, in order. A date printed without a year
// ("Aug 15 – Sep 14, 2026") takes the year of the next dated token, minus one if it would land after it.
export function dateTokens(text) {
  const s = String(text ?? "");
  const found = [];
  for (const { re, f } of DATE_RES) {
    for (const m of s.matchAll(re)) {
      if (found.some((t) => m.index < t.end && m.index + m[0].length > t.start)) continue;
      const [y, mo, d] = f(m);
      found.push({ y, m: mo, d, start: m.index, end: m.index + m[0].length, raw: m[0] });
    }
  }
  found.sort((a, b) => a.start - b.start);
  for (let i = found.length - 1; i >= 0; i--) {
    const t = found[i];
    if (Number.isNaN(t.y)) {
      const next = found.slice(i + 1).find((n) => !Number.isNaN(n.y));
      if (next) t.y = t.m > next.m || (t.m === next.m && t.d > next.d) ? next.y - 1 : next.y;
    }
  }
  return found.filter((t) => validDate(t.y, t.m, t.d)).map((t) => ({ iso: iso(t.y, t.m, t.d), raw: t.raw, start: t.start, end: t.end }));
}

// ---------- units ----------
// Canonical unit names. Only kWh and therms are calculable today; the others are recognized so that
// a bill in CCF, for example, is reported as unsupported rather than misread.
const UNIT_RES = [
  [/\bkwh\b|\bkilowatt[- ]?hours?\b/i, "kWh"],
  [/\bmwh\b|\bmegawatt[- ]?hours?\b/i, "MWh"],
  [/\btherms?\b|\bthm\b/i, "therms"],
  [/\bccf\b|\bhcf\b/i, "CCF"],
  [/\bmcf\b/i, "MCF"],
  [/\bdth\b|\bdekatherms?\b|\bmmbtu\b/i, "Dth"],
  [/\bgal(?:lons?)?\b/i, "gallons"],
];
export const UNIT_FUEL = { kWh: "electricity", MWh: "electricity", therms: "natural_gas", CCF: "natural_gas", MCF: "natural_gas", Dth: "natural_gas" };

export function unitsIn(text) {
  const s = String(text ?? "");
  const out = [];
  for (const [re, unit] of UNIT_RES) {
    const g = new RegExp(re.source, "gi");
    for (const m of s.matchAll(g)) out.push({ unit, start: m.index, end: m.index + m[0].length });
  }
  return out.sort((a, b) => a.start - b.start);
}

export function normalizeUnit(u) {
  if (u == null) return null;
  const hit = unitsIn(String(u))[0];
  return hit ? hit.unit : String(u);
}

// ---------- state + ZIP ----------
export const US_STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));
// "El Paso, TX 79902" · "TX 79902-1234". State must be a real two-letter code followed by a 5-digit ZIP.
export function stateZipTokens(text) {
  const s = String(text ?? "");
  const out = [];
  for (const m of s.matchAll(/\b([A-Z]{2}),?\s+(\d{5})(?:-\d{4})?(?!\d)/g)) {
    if (US_STATES.has(m[1])) out.push({ state: m[1], zip: m[2], start: m.index, end: m.index + m[0].length, raw: m[0] });
  }
  return out;
}
