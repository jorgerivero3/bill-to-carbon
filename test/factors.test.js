// Bundled EPA data: provenance, ZIP -> subregion lookups, and conversion accuracy.
// Expected emissions below were computed by hand from EPA's published values, not from lib code.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { EGRID, GAS_KG_PER_THERM, DATA_PROVENANCE, LB_TO_KG, gridRegion, zipInfo, electricityKg, gasKg } from "../lib/factors.js";

const factors = JSON.parse(fs.readFileSync("lib/data/emission-factors.json", "utf8"));
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

test("every source is official, versioned, dated, hashed and has a URL", () => {
  for (const [k, s] of Object.entries(factors.sources)) {
    assert.match(s.url, /^https:\/\/www\.epa\.gov\//, k);
    assert.ok(s.version && s.published && s.title && s.used_for, k);
    assert.match(s.sha256, /^[0-9a-f]{64}$/, k);
  }
  assert.equal(factors.sources.zipTool.version, "v14.3");
  assert.equal(factors.electricity.dataset, "eGRID2023 (rev. 2)");
  assert.equal(factors.electricity.unit, "lb CO2e/MWh");
  assert.ok(factors.electricity.methodology && factors.natural_gas.methodology);
});

test("all 27 US eGRID2023 subregions are present", () => {
  const expected = "AKGD AKMS AZNM CAMX ERCT FRCC HIMS HIOA MROE MROW NEWE NWPP NYCW NYLI NYUP PRMS RFCE RFCM RFCW RMPA SPNO SPSO SRMV SRMW SRSO SRTV SRVC".split(" ");
  assert.deepEqual(Object.keys(EGRID).sort(), expected);
  assert.equal(DATA_PROVENANCE.counts.subregions, 27);
  assert.ok(DATA_PROVENANCE.counts.zips > 40000);
});

test("subregion rates equal eGRID2023 rev. 2 published values (SRC2ERTA, lb/MWh)", () => {
  // From EPA eGRID2023 rev. 2, SRL23 sheet.
  near(EGRID.AZNM.lbPerMWh, 706.189);
  near(EGRID.ERCT.lbPerMWh, 736.629);
  near(EGRID.CAMX.lbPerMWh, 429.983);
  near(EGRID.FRCC.lbPerMWh, 784.785);
  near(EGRID.NYUP.lbPerMWh, 242.776);
  near(EGRID.PRMS.lbPerMWh, 1548.53);
});

test("El Paso ZIPs map to WECC Southwest (AZNM), not ERCOT", () => {
  for (const z of ["79901", "79902", "79927", "79932", "79936"]) {
    const r = gridRegion(z);
    assert.equal(r.status, "unique", z);
    assert.equal(r.code, "AZNM", z);
  }
  assert.equal(zipInfo("79902").state, "TX");
});

test("Austin and Oakland map to their own grids", () => {
  assert.equal(gridRegion("78741").code, "ERCT");
  assert.equal(gridRegion("94607").code, "CAMX");
});

test("ZIPs EPA lists in more than one subregion are ambiguous, never auto-picked", () => {
  const r = gridRegion("79938"); // El Paso County, split between AZNM and ERCT
  assert.equal(r.status, "ambiguous");
  assert.deepEqual(r.candidates.map((c) => c.code), ["AZNM", "ERCT"]);
  assert.equal(r.code, undefined);
  assert.equal(gridRegion("75948").candidates.length, 3);
});

test("ZIPs not in EPA's table are unknown", () => {
  assert.equal(gridRegion("00000").status, "unknown");
  assert.equal(gridRegion("99999").status, "unknown");
  assert.equal(gridRegion("7990").status, "unknown");
  assert.equal(gridRegion(null).status, "unknown");
});

test("electricity conversion: kWh → kg CO2e with the exact lb→kg constant", () => {
  assert.equal(LB_TO_KG, 0.45359237);
  near(electricityKg(2486, "AZNM"), 796.3203482543341, 1e-9);
  near(electricityKg(18640, "AZNM"), 5970.801002196616, 1e-9);
  near(electricityKg(9315, "ERCT"), 3112.4143728716, 1e-9);
  near(electricityKg(4820, "CAMX"), 940.0783787032024, 1e-9);
  assert.equal(electricityKg(0, "AZNM"), 0);
  assert.throws(() => electricityKg(100, "XXXX"));
});

test("natural gas factor is built from GHG Hub 2025 components with AR5 GWPs", () => {
  const g = factors.natural_gas;
  assert.equal(g.kg_co2_per_mmbtu, 53.06);
  assert.equal(g.g_ch4_per_mmbtu, 1);
  assert.equal(g.g_n2o_per_mmbtu, 0.1);
  assert.deepEqual([g.gwp.CH4, g.gwp.N2O], [28, 265]);
  near(GAS_KG_PER_THERM, 5.31145, 1e-9);
  near(gasKg(1284), 6819.9018, 1e-6);
});
