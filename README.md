# Bill → Carbon

**Utility bill in. Carbon report out.** Upload an electric or gas bill and get an emissions report where every number links back to the line on the bill it came from.

**Live demo:** [bill.jorgecoded.dev](https://bill.jorgecoded.dev)

![Bill → Carbon](public/og.png)

## What it does

1. **Reads the bill.** AI pulls out the usage, billing period and service location (plus the utility and street address as metadata), quoting the line each came from.
2. **Checks the reading.** Code confirms every value is printed on the bill exactly as reported, derives the unit, fuel, state and ZIP from the bill text itself, and checks the bill's own math.
3. **Does the math.** Code maps the service ZIP to its EPA eGRID subregion and calculates emissions from official EPA factors.
4. **Says how sure it is.** Every report is **Verified**, **Needs review** or **Unable to calculate**, with the reasons listed.
5. **Shows its work.** Click any number in the report to see it highlighted on the original bill.

![Report with source highlights](docs/screenshot.png)

## Why it's built this way

Language models are good at reading messy documents and bad at being trusted blindly. So the AI gets exactly one job, and everything around it is plain code that checks it:

- **The AI must quote its source, and the quote must prove the value.** Every field comes back as `{ value, exact quote, line number }`. A quote that isn't on that line is rejected. A number must equal one whole number printed inside the quote; see [Verification rules](#verification-rules).
- **Code derives what it can.** The usage unit, fuel type, state and ZIP are read from the bill text by code. The AI's own answers for those are only cross-checks; a disagreement sends the report to review.
- **The bill checks itself.** Meter reads × multiplier must equal usage; rate × usage must equal the charge; the billing dates must be real, in order and match any printed day count.
- **The AI never calculates.** Grid lookup, emission factors and arithmetic are deterministic code with cited, versioned sources.
- **No number beats a wrong number.** Missing, invalid or unsupported inputs give no total. Uncertain ones give a clearly labeled provisional total for a person to confirm.

## How it works

```
bill (PDF / PNG / JPG)
  │
  ├─ 1. Text layer        pdf.js (PDFs) or Tesseract OCR (images) → numbered lines + bounding boxes
  ├─ 2. Extract  [AI]     Claude fills a strict tool schema; every field = { value, quote, line }
  ├─ 3. Verify   [code]   quote must exist on the cited line · value must equal a whole token in it
  │                       unit, fuel, state, ZIP derived from bill text · service vs remit-to address
  │                       decoys (history, averages, meter reads, dollar amounts) rejected
  │                       dates, meter math, charge math, ZIP↔state, OCR confidence checked
  ├─ 4. Calculate [code]  service ZIP → EPA Power Profiler ZIP table → eGRID subregion → kg CO₂e
  └─ 5. Report            Verified / Needs review / Unable to calculate, with reasons;
                          each value links to its highlighted line(s) on the original bill
```

Each run reports the model used, latency and token counts.

## Report states

| State | Meaning | Total shown |
|---|---|---|
| **Verified** | Every required input passed every applicable check. Required means needed by the methodology: usage, unit, billing period, and, for electricity only, a service ZIP with one eGRID subregion. | The emissions total. |
| **Needs review** | A number can be computed, but something needs a person: low OCR confidence on a required input, a failed meter or charge check, an AI answer that disagrees with the bill, a service ZIP the bill doesn't establish unambiguously (e.g. a second unlabeled ZIP), a ZIP EPA lists in more than one grid region, a ZIP/state mismatch, or an unusual billing period. | Labeled **provisional**, never as verified. A ZIP split across grid regions shows a range, one figure per candidate region, not a single total. |
| **Unable to calculate** | A required input is missing, rejected (quote not on the bill, value not in the quote, historical usage, reversed dates…), or unsupported (unit, ZIP not in EPA's table, negative net usage). For electricity: no service ZIP can be established, e.g. the bill's only ZIPs are mailing or remit-to addresses. | None. The blocking reasons are listed. |

**Minimum sufficient evidence.** The report asks only for what its methodology needs. The street address, city, customer name and utility name are descriptive metadata: shown when read, never required, and they can't make a report "needs review" or "unable". For natural gas, the factor is the same everywhere, so all address and geographic information is informational.

The API response carries `state`, plus separate `extraction.status` (`complete` / `partial` / `failed`) and `calculation.status` (`verified` / `provisional` / `not_calculated`), the derived inputs with their source lines, every check with `pass` / `fail` / `not_applicable`, and a list of `issues`, each tagged `blocker`, `review` or `info` (`info` never changes the state; also listed in `notes`). A check whose inputs aren't on the bill (for example, no single rate line) is `not_applicable`, never counted as passed.

**"Verified" refers to internal data validation against the uploaded bill. It is not independent third-party verification or assurance of emissions.**

## Verification rules

**Numbers.** Code tokenizes the cited *line* and accepts a value only if it equals one whole printed number whose digits sit inside the quote. Thousands separators (`2,486`), decimals, currency (`$0.1124`), negatives (`-$318.42`, `($318.42)`, `318.42 CR`) are parsed explicitly. There is no substring, digit-concatenation or rounding fallback:

| Bill shows | AI says | Before (total displayed) | Now |
|---|---|---|---|
| `2,486` | 248 | accepted, 0.08 t | rejected, no total |
| `112.5` | 12.5 | accepted | rejected |
| `2,486` | 2486.4 | accepted with no flags (rounded-integer fallback) | rejected |
| `2,486` (quote `"486"`) | 486 | accepted, 0.16 t | rejected: quote cuts a printed number |
| `Meter E-30871` | 30871 | accepted with no flags, 9.89 t | rejected: identifiers aren't quantities |
| `Same month last year: 1,980 kWh` | 1980 | accepted, 0.63 t | rejected: historical usage |
| `61,204` (previous read) | usage 61204 | accepted, 19.61 t | rejected: usage equals a meter read |

Before, where meter reads were present the meter check raised a flag, but the total was still shown as the result. These cases are reproduced in the test suite.

Usage must also be finite and not a dollar amount or percentage. Negative net usage (net export, adjustments) is accepted as what the bill says but not calculated: location-based Scope 2 needs energy delivered from the grid, so the report explains that and asks for that figure.

**Unit and fuel.** The unit is read next to the usage number, in its cell, on its line, or in a column header just above (as on the realistic sample's meter table). Fuel follows from the unit (kWh → electricity, therms → natural gas). If the AI's unit or fuel disagrees, the bill wins and the report needs review. Only kWh and therms are calculated; CCF, MCF, MWh and others are recognized and reported as unsupported.

**Service location (electricity).** The calculation needs one thing from the address: the service ZIP, to find the eGRID subregion. Code finds every ZIP on the bill (`TX 79902`, `Service ZIP: 79902`, …) and classifies it by the nearest label at or before it (its own cell, cells to its left, then lines above): service ("Service address", "Service for", "Premises", "Service location"), mailing ("Remit to", "PO Box", "Mailing address", "Billing address", "Payable to"), or unlabeled. Then:

| Bill evidence | Result |
|---|---|
| One service-labeled ZIP | Used. If the AI quoted a different address (e.g. the remit-to), review. |
| No label, the quoted ZIP is the only non-mailing ZIP | Used, no review: a label isn't required. |
| No label, the quoted ZIP plus other non-mailing ZIPs | Used, review (genuine ambiguity). |
| Nothing quoted, one non-mailing ZIP | Used, review (not confirmed by the read). |
| Several service-labeled ZIPs | Review if the read picked one of them, otherwise unable. |
| Only mailing/remit-to ZIPs, or none | Unable. A mailing ZIP is never used. |

The ZIP's line counts as evidence for OCR confidence and highlighting. When a state is printed with the ZIP, it must match EPA's ZIP data (review if not); when it isn't, the state is taken from EPA's ZIP data and labeled as such. The full street address, city and customer name aren't required. If the AI returns them, they're checked against the bill and shown, but any problem is only a note.

**Service location (natural gas).** Reported when available, with the same checks, but every result is informational: a missing, unconfirmed or mailing address can't change a gas report's state.

**Billing period.** Both dates must be real calendar dates printed in their quotes (formats like `Sep 19, 2026`, `09/19/26`, `2026-09-19`, and year-less ranges like `Aug 15 – Sep 14, 2026`). Reversed, same-day or >100-day periods block the calculation; periods outside 20–40 days, in the future, or disagreeing with a printed day count need review.

**Meter and charge arithmetic.** `(current − previous) × multiplier = usage`, within one unit of the reads' printed precision (meter rollover is handled and flagged). The multiplier must itself be quoted from the bill; if none is printed, 1 is assumed and said so. `rate × usage = charge`, within a cent plus the rounding of the printed rate.

## Try it

- **On the site:** press **See how it works** for a step-by-step walkthrough, or upload your own bill under **Try it on a real bill**.
- **Sample bills** (fictional utilities and customers) are in [`public/samples/`](public/samples/).
- **Hard test:** [`realistic-el-paso.pdf`](public/samples/realistic-el-paso.pdf) is laid out like a real bill, with decoys: a 13-month usage history, last year's usage, and a remit-to address in another state. The correct read is 2,486 kWh in El Paso, ZIP 79902 (AZNM grid) ≈ 0.80 t CO₂e, and it's kept as a regression fixture along with each decoy.

## Project structure

| Path | What it does |
|---|---|
| `lib/textlayer.js` | PDF text or OCR → numbered lines with bounding boxes |
| `lib/extract.js` | The single model call (tool use with a fixed schema) |
| `lib/verify.js` | Quote and token checks, derived inputs, consistency checks, report state, emissions |
| `lib/parse.js` | Deterministic parsing of numbers, dates, units and state/ZIP from bill text |
| `lib/factors.js` | Loads the bundled EPA data; ZIP → eGRID subregion lookup; conversions |
| `lib/data/` | Generated EPA data (factors, ZIP table) with provenance. Don't edit by hand |
| `lib/handler.js` | Upload parsing, limits and error handling |
| `api/extract.js` | Vercel function entry point |
| `server.js` | Local dev server |
| `public/index.html` | Demo walkthrough, live upload UI, contact section |
| `test/` | Parser, data and verifier tests: real PDF text layers, synthetic OCR layers, stubbed AI answers |
| `scripts/build-epa-data.mjs` | Rebuilds `lib/data/` from pinned EPA files and cross-validates them |
| `scripts/` | Also: sample bill generators, build step, link-preview image source |

**Stack:** Node.js · Claude API (tool use) · pdf.js · Tesseract.js · Express (local) · Vercel Functions

## Run locally

```bash
npm install
ANTHROPIC_API_KEY=sk-ant-... npm start   # http://localhost:3000
npm test                                 # no API key needed
```

The tests need no API key and no network. They run the real PDF text layer on the sample bills, plus synthetic OCR layers, with the AI's answers stubbed. They cover partial and decimal number mismatches, thousands separators, unrelated tokens, made-up quotes, right quotes with wrong values, wrong units and fuel, wrong ZIPs, remit-to addresses, historical usage, invalid and reversed dates, failed meter and charge math, missing optional fields, low OCR confidence, ambiguous and unknown grid regions, conversion accuracy against hand-computed EPA values, and which report state each case gets.

Regenerate samples with `npm run samples` and `node scripts/make-realistic-bill.mjs`.

## Deploy

Runs on Vercel with an Anthropic API key.

1. **Anthropic:** create a dedicated workspace in the [Claude Console](https://platform.claude.com), set a monthly spend limit on it, and create an API key there.
2. **Vercel:** import the repo (framework: **Other**; `vercel.json` handles the build) and add `ANTHROPIC_API_KEY` under Environment Variables.
3. **Domain (optional):** add it under Settings → Domains and create the CNAME Vercel shows. If you change domains, update the canonical and preview URLs in `public/index.html`.

Without a key the site still loads, and uploads reply "The AI service isn't configured yet."

| Env var | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | (required) | Claude API access |
| `MODEL` | `claude-sonnet-4-6` | Model for extraction |
| `DAILY_LIMIT` | `100` | Uploads per day, per instance |
| `PER_IP_HOURLY` | `5` | Uploads per visitor per hour, per instance |

On serverless, the in-app limits are per instance. The workspace spend limit is the real cost cap.

## Privacy

Uploads (up to 4 MB) are processed in memory and never stored. The bill's text is sent to the Claude API to be read.

## Limits and roadmap

**Supported today**
- Grid regions: all 27 eGRID2023 subregions (50 states, DC, Puerto Rico) via EPA's ZIP table. 2,955 of 41,588 ZIPs are split between subregions; those need a person to pick the region from the serving utility.
- Units: kWh of electricity, therms of natural gas
- Scanned PDFs without a text layer need to be uploaded as an image

**Known limitations**
- Location-based Scope 2 only: no market-based (utility-specific) factors, and grid transmission losses (Scope 3) aren't included.
- eGRID2023 describes 2023 generation. It's EPA's latest release, but it lags the bill year; that's standard practice, and the dataset year is shown on every report.
- ZIP → state checks use EPA's 2018 Power Profiler `zip.csv` (the file its web tool still loads). Newer ZIPs simply aren't checked; they're never failed for it.
- Service/mailing labeling is heuristic. An unusual layout can send a correct service ZIP to review or, if every ZIP on the bill looks like a mailing address, to "unable". A ZIP classified as mailing is never used. A bill that prints no service address at all, only an unlabeled customer mailing address, can't be told apart from one where the two are the same; the single unlabeled ZIP is used.
- One meter, one usage figure per bill. Multi-meter, demand (kW), time-of-use and net-metered bills need review or manual entry.
- CCF/MCF gas bills aren't calculated yet: they need the bill's own therm conversion (BTU) factor.

**Next**
- Accuracy page: field-level results on a labeled set of real bills
- CCF/MCF support using the BTU factor printed on the bill (verified like any other field)
- Market-based Scope 2 using utility-specific emission rates
- Multi-bill uploads that roll up into an annual footprint

## Data sources

All factors and mappings are generated into `lib/data/` by `scripts/build-epa-data.mjs` from official EPA files. Nothing is typed in by hand. The app makes no data calls at runtime.

| Data | Source (official EPA file) | Version / published | Used for |
|---|---|---|---|
| ZIP → eGRID subregion(s); subregion rates | [Power Profiler ZIP Code Tool](https://www.epa.gov/system/files/documents/2025-06/power_profiler_zipcode_tool_v14.3.xlsx) | v14.3, eGRID2023 rev. 2, 2025-06-12 | Grid region and factor |
| Subregion rates (cross-check) | [eGRID2023 data file, SRL23 sheet](https://www.epa.gov/system/files/documents/2025-06/egrid2023_data_rev2.xlsx) | eGRID2023 rev. 2, June 2025 | Independent validation of every rate |
| Natural gas factors, GWPs | [GHG Emission Factors Hub](https://www.epa.gov/system/files/other-files/2025-01/ghg-emission-factors-hub-2025.xlsx) | 2025, 2025-01-15 | Gas factor |
| ZIP → state | [Power Profiler `zip.csv`](https://www.epa.gov/sites/production/files/2018-12/zip.csv) | 2018-12 | Address consistency check only |

**Electricity (Scope 2, location-based):** eGRID subregion annual CO₂e total output emission rate (`SRC2ERTA`), lb/MWh.
`kg CO₂e = kWh ÷ 1000 × lb/MWh × 0.45359237`. Example: El Paso (AZNM) 706.189 lb/MWh; 2,486 kWh → 796.3 kg.

**Natural gas (Scope 1):** GHG Hub Table 1: 53.06 kg CO₂, 1 g CH₄, 0.1 g N₂O per MMBtu; AR5 100-year GWPs (CH₄ 28, N₂O 265).
`kg CO₂e/therm = 0.1 × (53.06 + 1×28/1000 + 0.1×265/1000) = 5.31145`.

**Validation at build time** (the build fails if any of these don't hold):
- Each file's SHA-256 matches the pinned hash, and the workbooks' own version and release date match.
- All 27 subregion rates (CO₂e, CO₂, CH₄, N₂O) and names are identical in the ZIP tool and the eGRID data file.
- eGRID's CO₂e equals CO₂ + AR5-weighted CH₄ and N₂O, recomputed from each subregion's annual mass totals, so electricity and gas use the same GWP basis.
- Every ZIP maps to a known subregion; the gas factor is computed from the GHG Hub's components, not copied.

### Updating the data

```bash
NODE_USE_ENV_PROXY=1 npm run data      # downloads to .data-cache/, verifies, writes lib/data/
npm run data:check                     # confirms lib/data/ matches the pinned sources
npm test
```

When EPA publishes a new release (for example eGRID2024), update the URL, version, published date and SHA-256 for that source in `scripts/build-epa-data.mjs`, run `npm run data`, review the diff in `lib/data/` and the test expectations that cite specific EPA values, and commit. A silently republished file fails the hash check rather than slipping in. (`NODE_USE_ENV_PROXY=1` is only needed behind an HTTPS proxy.)

Results are estimates for planning and customer questionnaires. "Verified" means a report passed this tool's internal checks against the bill; it is not third-party verification or assurance.

## Work with me

Need a footprint from your company's utility bills? Email [jorge@jorgecoded.dev](mailto:jorge@jorgecoded.dev).

Built by [Jorge Rivero](https://jorgecoded.dev) · MIT License
