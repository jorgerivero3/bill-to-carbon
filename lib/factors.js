// Emission factors and grid-region lookup. Plain data, no AI.
//
// Electricity: EPA eGRID2023 (rev. 2, June 2025) subregion total output CO2e rates, lb/MWh.
//   https://www.epa.gov/egrid/summary-data
// Natural gas: EPA GHG Emission Factors Hub — 53.06 kg CO2, 1 g CH4, 0.1 g N2O per MMBtu,
//   AR5 GWPs (CH4 28, N2O 265) => 5.31 kg CO2e per therm (0.1 MMBtu).

export const EGRID = {
  CAMX: { name: "WECC California", lbPerMWh: 430.0 },
  AZNM: { name: "WECC Southwest", lbPerMWh: 706.2 },
  ERCT: { name: "ERCOT All", lbPerMWh: 736.6 },
  FRCC: { name: "FRCC All", lbPerMWh: 784.8 },
  AKGD: { name: "ASCC Alaska Grid", lbPerMWh: 905.1 },
};
export const EGRID_SOURCE = "EPA eGRID2023 (rev. 2), subregion total output CO2e rate";

export const GAS_KG_PER_THERM = 5.31;
export const GAS_SOURCE = "EPA GHG Emission Factors Hub, natural gas";

const LB_PER_KG = 2.20462;

// v1 lookup: covers the regions above. ZIPs are approximate at region edges;
// a full EPA Power Profiler ZIP table is the planned replacement.
export function gridRegion(state, zip) {
  const st = (state || "").toUpperCase().trim();
  const z = String(zip || "").slice(0, 3);
  if (st === "CA") return { code: "CAMX", exact: true };
  if (st === "AZ" || st === "NM") return { code: "AZNM", exact: true };
  if (st === "TX") {
    // El Paso area (798xx–799xx, 885xx) is served by the WECC Southwest grid, not ERCOT.
    if (["798", "799", "885"].includes(z)) return { code: "AZNM", exact: true };
    return { code: "ERCT", exact: false, note: "Most of Texas is on ERCOT; some areas (Panhandle, East Texas) are not." };
  }
  if (st === "FL") return { code: "FRCC", exact: false, note: "The Florida Panhandle is on a different grid." };
  if (st === "AK") return { code: "AKGD", exact: false };
  return null;
}

export function electricityKg(kwh, region) {
  return ((kwh / 1000) * EGRID[region].lbPerMWh) / LB_PER_KG;
}

export function gasKg(therms) {
  return therms * GAS_KG_PER_THERM;
}
