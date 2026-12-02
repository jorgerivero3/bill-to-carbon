// Rebuilds lib/data/*.json from official EPA files, reproducibly.
//
//   npm run data            download (if not cached) -> verify SHA-256 -> cross-validate -> write JSON
//   npm run data -- --check verify the committed JSON matches what the sources produce (no writes)
//
// Downloads go to .data-cache/ (gitignored). If EPA republishes a file, its hash changes and this script
// stops: review the new release, then update SOURCES below (URL, version, date, sha256) deliberately.
// Behind an HTTPS proxy, run with NODE_USE_ENV_PROXY=1 (Node >= 22.21) so fetch() uses it.
//
// Nothing here is hand-entered: every factor and mapping is read from the files below, and the
// electricity rates are read from two separate EPA workbooks and must agree.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { openWorkbook, excelDate } from "./data/xlsx.mjs";

const SOURCES = {
  zipTool: {
    title: "EPA Power Profiler ZIP Code Tool with eGRID2023 (rev. 2) data",
    version: "v14.3",
    published: "2025-06-12",
    url: "https://www.epa.gov/system/files/documents/2025-06/power_profiler_zipcode_tool_v14.3.xlsx",
    sha256: "457b0191916debb12802138a1ffbfc39953eca83b035aeaeeffca2b38076fe01",
    used_for: "ZIP code -> eGRID subregion(s); subregion total output emission rates",
  },
  egrid: {
    title: "EPA eGRID2023 data file (rev. 2), SRL23 subregion sheet",
    version: "eGRID2023 rev. 2",
    published: "2025-06",
    url: "https://www.epa.gov/system/files/documents/2025-06/egrid2023_data_rev2.xlsx",
    sha256: "895cd81dd8662406189ad8adf5a2578dcb362cdb5cff7cca81b10ee6bd2447c6",
    used_for: "Independent cross-check of every subregion rate; GWP basis check",
  },
  ghgHub: {
    title: "EPA GHG Emission Factors Hub (2025)",
    version: "2025",
    published: "2025-01-15",
    url: "https://www.epa.gov/system/files/other-files/2025-01/ghg-emission-factors-hub-2025.xlsx",
    sha256: "43afb91d79b2ae765b3a447549d9e1021a144a407cec5eb804be9fcf69a668a7",
    used_for: "Natural gas stationary combustion factors (Table 1) and 100-year GWPs",
  },
  zipState: {
    title: "EPA Power Profiler ZIP/utility lookup (zip.csv)",
    version: "2018-12",
    published: "2018-12",
    url: "https://www.epa.gov/sites/production/files/2018-12/zip.csv",
    sha256: "33d33352c4563c8524862b94ab8e948a7b75c8ee42da5c92cce2b4d47801f523",
    used_for: "ZIP -> state, for address consistency checks only (never for grid region)",
  },
};

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CACHE = path.join(ROOT, ".data-cache");
const OUT = path.join(ROOT, "lib", "data");
const CHECK = process.argv.includes("--check");

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const fail = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

async function get(key) {
  const src = SOURCES[key];
  const file = path.join(CACHE, path.basename(new URL(src.url).pathname));
  if (!fs.existsSync(file)) {
    fs.mkdirSync(CACHE, { recursive: true });
    console.log(`↓ ${src.url}`);
    const res = await fetch(src.url, { redirect: "follow" });
    if (!res.ok) fail(`Download failed (${res.status}) for ${src.url}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const buf = fs.readFileSync(file);
  const h = sha(buf);
  if (h !== src.sha256) fail(`${path.basename(file)} SHA-256 is ${h}, expected ${src.sha256}.\nEPA may have republished it. Review the new release before updating SOURCES.`);
  console.log(`✓ ${path.basename(file)}  sha256 ${h.slice(0, 16)}…`);
  return buf;
}

// ---------- ZIP tool: ZIP -> subregions, and subregion rates ----------
function readZipTool(buf) {
  const wb = openWorkbook(buf);
  const intro = wb.rows("Introduction").filter(Boolean);
  const title = intro.flat().find((v) => typeof v === "string" && /Power Profiler ZIP Code Tool/.test(v));
  const version = intro.flat().find((v) => typeof v === "string" && /^Version /.test(v));
  const relRow = intro.find((r) => r.includes("Released:"));
  const released = excelDate(relRow[relRow.indexOf("Released:") + 1]);
  if (!/eGRID2023_rev2/.test(title)) fail(`Unexpected ZIP tool title: ${title}`);
  if (version !== `Version ${SOURCES.zipTool.version.slice(1)}`) fail(`Unexpected ZIP tool version: ${version}`);
  if (released !== SOURCES.zipTool.published) fail(`Unexpected ZIP tool release date: ${released}`);

  const zips = new Map();
  const rows = wb.rows("Zip-subregion");
  if (String(rows[0][0]).toLowerCase() !== "zip") fail("Zip-subregion sheet header changed.");
  for (const r of rows.slice(1)) {
    if (!r || r[0] == null) continue;
    const zip = String(r[0]).padStart(5, "0");
    if (!/^\d{5}$/.test(zip)) fail(`Bad ZIP in ZIP tool: ${r[0]}`);
    const subs = [r[1], r[2], r[3]].filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim());
    if (!subs.length) fail(`ZIP ${zip} has no subregion.`);
    if (zips.has(zip)) fail(`Duplicate ZIP ${zip} in ZIP tool.`);
    zips.set(zip, [...new Set(subs)]);
  }

  const rates = {};
  const rr = wb.rows("Subregion Rates (lbs-MWh)");
  const hdr = rr[3];
  const col = (k) => { const i = hdr.indexOf(k); if (i < 0) fail(`ZIP tool rates sheet missing ${k}`); return i; };
  for (const r of rr.slice(4)) {
    if (!r || !r[col("SUBRGN")]) continue;
    rates[r[col("SUBRGN")]] = {
      name: String(r[col("SRNAME")]).trim(),
      co2e: r[col("SRC2ERTA")], co2: r[col("SRCO2RTA")], ch4: r[col("SRCH4RTA")], n2o: r[col("SRN2ORTA")],
      gridGrossLoss: r[col("GGRSLOSS")],
    };
  }
  return { zips, rates, title, version, released };
}

// ---------- eGRID2023 rev2 data file: SRL23 ----------
function readEgrid(buf) {
  const wb = openWorkbook(buf);
  const rows = wb.rows("SRL23");
  const hdr = rows[1];
  const col = (k) => { const i = hdr.indexOf(k); if (i < 0) fail(`SRL23 missing ${k}`); return i; };
  const out = {};
  for (const r of rows.slice(2)) {
    if (!r || !r[col("SUBRGN")]) continue;
    if (r[col("YEAR")] !== 2023) fail(`SRL23 data year is ${r[col("YEAR")]}, expected 2023.`);
    out[r[col("SUBRGN")]] = {
      name: String(r[col("SRNAME")]).trim(),
      co2e: r[col("SRC2ERTA")], co2: r[col("SRCO2RTA")], ch4: r[col("SRCH4RTA")], n2o: r[col("SRN2ORTA")],
      co2Tons: r[col("SRCO2AN")], ch4Lb: r[col("SRCH4AN")], n2oLb: r[col("SRN2OAN")], co2eTons: r[col("SRCO2EQA")],
    };
  }
  return out;
}

// ---------- GHG Emission Factors Hub: natural gas + GWPs ----------
function readHub(buf) {
  const wb = openWorkbook(buf);
  const rows = wb.rows(wb.sheetNames[0]).filter(Boolean).map((r) => r.filter((v) => v !== null && v !== undefined && v !== ""));
  const modified = rows.flat().find((v) => typeof v === "string" && /^Last Modified:/.test(v));
  if (!/January 15, 2025/.test(modified || "")) fail(`Unexpected GHG Hub date: ${modified}`);
  const gwpRow = (g) => rows.find((r) => r.length === 2 && r[0] === g && typeof r[1] === "number");
  const gwp = { CH4: gwpRow("CH4")?.[1], N2O: gwpRow("N2O")?.[1] };
  if (!rows.some((r) => r.some((v) => typeof v === "string" && /Fifth Assessment Report \(AR5\)/.test(v)))) fail("GHG Hub GWP source is no longer AR5.");
  // Table 1, Stationary Combustion: Natural Gas | mmBtu/scf | kg CO2/mmBtu | g CH4/mmBtu | g N2O/mmBtu | kg CO2/scf | g CH4/scf | g N2O/scf
  const ng = rows.find((r) => r[0] === "Natural Gas" && r.length === 8 && r.slice(1).every((v) => typeof v === "number"));
  if (!ng) fail("Natural gas row not found in GHG Hub Table 1.");
  const [, mmbtuPerScf, kgCO2, gCH4, gN2O] = ng;
  if (!gwp.CH4 || !gwp.N2O) fail("GWPs not found in GHG Hub.");
  return { gwp, mmbtuPerScf, kgCO2PerMMBtu: kgCO2, gCH4PerMMBtu: gCH4, gN2OPerMMBtu: gN2O, modified };
}

// ---------- zip.csv: ZIP -> state ----------
function readZipState(buf) {
  const text = buf.toString("utf8").replace(/^﻿/, "");
  const [head, ...lines] = text.split(/\r?\n/);
  const h = head.split(",");
  const zi = h.indexOf("zip"), si = h.indexOf("state");
  if (zi < 0 || si < 0) fail("zip.csv header changed.");
  const out = new Map();
  for (const ln of lines) {
    if (!ln.trim()) continue;
    const c = ln.split(",");
    const zip = c[zi].padStart(5, "0"), st = c[si].trim();
    if (!/^\d{5}$/.test(zip) || !/^[A-Z]{2}$/.test(st)) continue;
    const prev = out.get(zip);
    out.set(zip, prev && prev !== st ? "??" : st); // ZIPs listed in two states are left unchecked
  }
  return out;
}

const close = (a, b, tol) => Math.abs(a - b) <= tol;

async function main() {
  const zt = readZipTool(await get("zipTool"));
  const eg = readEgrid(await get("egrid"));
  const hub = readHub(await get("ghgHub"));
  const zs = readZipState(await get("zipState"));

  // 1) Every subregion rate must match between the ZIP tool and the eGRID data file.
  const codes = Object.keys(zt.rates).sort();
  if (codes.join() !== Object.keys(eg).sort().join()) fail(`Subregion lists differ: ${codes} vs ${Object.keys(eg).sort()}`);
  for (const c of codes) {
    for (const k of ["co2e", "co2", "ch4", "n2o"]) {
      if (!close(zt.rates[c][k], eg[c][k], 0.0005)) fail(`${c} ${k}: ZIP tool ${zt.rates[c][k]} ≠ eGRID ${eg[c][k]}`);
    }
    if (zt.rates[c].name !== eg[c].name) fail(`${c} name differs: ${zt.rates[c].name} vs ${eg[c].name}`);
    // 2) eGRID's CO2e must be CO2 + AR5-weighted CH4/N2O (mass totals; tons vs lb), same GWPs as the gas factor.
    const e = eg[c];
    const recomputed = e.co2Tons + (e.ch4Lb * hub.gwp.CH4 + e.n2oLb * hub.gwp.N2O) / 2000;
    if (!close(recomputed, e.co2eTons, Math.max(0.05, e.co2eTons * 1e-7))) fail(`${c}: eGRID CO2e doesn't match AR5 GWPs (${recomputed} vs ${e.co2eTons}).`);
  }
  // 3) Every ZIP points at a known subregion.
  for (const [z, subs] of zt.zips) for (const s of subs) if (!zt.rates[s]) fail(`ZIP ${z} maps to unknown subregion ${s}`);

  // Natural gas: kg CO2e per therm (1 therm = 0.1 MMBtu), computed from the Hub's components.
  const kgPerMMBtu = hub.kgCO2PerMMBtu + (hub.gCH4PerMMBtu * hub.gwp.CH4 + hub.gN2OPerMMBtu * hub.gwp.N2O) / 1000;
  const kgPerTherm = +(kgPerMMBtu * 0.1).toFixed(6);

  const factors = {
    generated_by: "scripts/build-epa-data.mjs — do not edit by hand",
    sources: Object.fromEntries(Object.entries(SOURCES).map(([k, v]) => [k, v])),
    electricity: {
      dataset: "eGRID2023 (rev. 2)",
      metric: "Subregion annual CO2e total output emission rate (SRC2ERTA)",
      unit: "lb CO2e/MWh",
      gwp: "IPCC AR5 100-year (CH4 28, N2O 265), verified against eGRID mass totals at build time",
      methodology: "Location-based Scope 2 = kWh / 1000 × subregion lb CO2e/MWh × 0.45359237 kg/lb. Grid gross loss (Scope 3) is not included.",
      subregions: Object.fromEntries(codes.map((c) => [c, {
        name: zt.rates[c].name,
        lb_co2e_per_mwh: zt.rates[c].co2e,
        lb_co2_per_mwh: zt.rates[c].co2,
        lb_ch4_per_mwh: zt.rates[c].ch4,
        lb_n2o_per_mwh: zt.rates[c].n2o,
        grid_gross_loss: zt.rates[c].gridGrossLoss,
      }])),
    },
    natural_gas: {
      dataset: "EPA GHG Emission Factors Hub 2025, Table 1 (Stationary Combustion), Natural Gas",
      kg_co2_per_mmbtu: hub.kgCO2PerMMBtu,
      g_ch4_per_mmbtu: hub.gCH4PerMMBtu,
      g_n2o_per_mmbtu: hub.gN2OPerMMBtu,
      gwp: { CH4: hub.gwp.CH4, N2O: hub.gwp.N2O, basis: "IPCC AR5 100-year" },
      kg_co2e_per_therm: kgPerTherm,
      unit: "kg CO2e/therm",
      methodology: "Scope 1 = therms × 0.1 MMBtu/therm × (CO2 + CH4×GWP + N2O×GWP). Factors are per MMBtu HHV.",
    },
  };

  // ZIP table, grouped to keep the bundle small: "STATE|SUB1 SUB2" -> "zip zip zip ..."
  const groups = {};
  let ambiguous = 0, noState = 0;
  for (const z of [...zt.zips.keys()].sort()) {
    const subs = zt.zips.get(z);
    if (subs.length > 1) ambiguous++;
    let st = zs.get(z) || "";
    if (st === "??") st = "";
    if (!st) noState++;
    (groups[`${st}|${subs.join(" ")}`] ||= []).push(z);
  }
  const zipData = {
    generated_by: "scripts/build-epa-data.mjs — do not edit by hand",
    subregion_source: SOURCES.zipTool,
    state_source: SOURCES.zipState,
    note: "Subregions are listed in EPA's order. When a ZIP has more than one, EPA says to determine the subregion from the serving utility; this app never picks one automatically.",
    counts: { zips: zt.zips.size, multi_subregion_zips: ambiguous, zips_without_state: noState, subregions: codes.length },
    groups: Object.fromEntries(Object.entries(groups).sort().map(([k, v]) => [k, v.join(" ")])),
  };

  const files = {
    "emission-factors.json": JSON.stringify(factors, null, 2) + "\n",
    "zip-subregions.json": JSON.stringify(zipData) + "\n",
  };
  if (CHECK) {
    for (const [f, body] of Object.entries(files)) {
      const cur = fs.existsSync(path.join(OUT, f)) ? fs.readFileSync(path.join(OUT, f), "utf8") : "";
      if (cur !== body) fail(`lib/data/${f} is out of date. Run: npm run data`);
    }
    console.log("✓ lib/data matches the pinned EPA sources.");
  } else {
    fs.mkdirSync(OUT, { recursive: true });
    for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(OUT, f), body);
    console.log(`✓ wrote lib/data/ (${zt.zips.size} ZIPs, ${ambiguous} with multiple subregions, ${codes.length} subregions, gas ${kgPerTherm} kg CO2e/therm)`);
  }
}

main().catch((e) => fail(e.stack || e.message));
