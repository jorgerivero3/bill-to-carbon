# Bill → Carbon

**Utility bill in. Carbon report out.** Upload an electric or gas bill and get an emissions report where every number links back to the line on the bill it came from.

**Live demo:** [bill.jorgecoded.dev](https://bill.jorgecoded.dev)

![Bill → Carbon](public/og.png)

## What it does

1. **Reads the bill.** AI pulls out the utility, service address, billing period and usage.
2. **Checks the reading.** Code confirms every value actually appears on the bill and that the bill's own math adds up.
3. **Does the math.** Code maps the address to its EPA grid region and calculates emissions from official EPA factors.
4. **Shows its work.** Click any number in the report to see it highlighted on the original bill.

![Report with source highlights](docs/screenshot.png)

## Why it's built this way

Language models are good at reading messy documents and bad at being trusted blindly. So the AI gets exactly one job, and everything around it is plain code that checks it:

- **The AI must quote its source.** Every field comes back as `{ value, exact quote, line number }`. If the quote isn't on that line, or the number isn't in the quote, the value is rejected.
- **The bill checks itself.** Current read minus previous read must equal usage; rate × usage must equal the charge.
- **The AI never calculates.** Grid lookup, emission factors and arithmetic are deterministic code with cited sources.
- **No number beats a wrong number.** Unsupported regions or units return no total instead of a guess. Low-confidence OCR is flagged for a person to review.

## How it works

```
bill (PDF / PNG / JPG)
  │
  ├─ 1. Text layer        pdf.js (PDFs) or Tesseract OCR (images) → numbered lines + bounding boxes
  ├─ 2. Extract  [AI]     Claude fills a strict tool schema; every field = { value, quote, line }
  ├─ 3. Verify   [code]   quote must exist on the cited line · number must appear in the quote
  │                       meter reads must add up · rate × usage must equal the charge
  │                       low OCR confidence or any failed check → flagged for review
  ├─ 4. Calculate [code]  service ZIP → EPA eGRID subregion → CO₂e factor → kg CO₂e
  └─ 5. Report            each value links to its highlighted line on the original bill
```

Each run reports the model used, latency and token counts.

## Try it

- **On the site:** press **See how it works** for a step-by-step walkthrough, or upload your own bill under **Try it on a real bill**.
- **Sample bills** (fictional utilities and customers) are in [`public/samples/`](public/samples/).
- **Hard test:** [`realistic-el-paso.pdf`](public/samples/realistic-el-paso.pdf) is laid out like a real bill, with decoys: a 13-month usage history, last year's usage, and a remit-to address in another state. The correct read is 2,486 kWh in El Paso (AZNM grid) ≈ 0.80 t CO₂e.

## Project structure

| Path | What it does |
|---|---|
| `lib/textlayer.js` | PDF text or OCR → numbered lines with bounding boxes |
| `lib/extract.js` | The single model call (tool use with a fixed schema) |
| `lib/verify.js` | Quote checks, bill-math checks, review flags, emissions |
| `lib/factors.js` | EPA eGRID2023 and natural gas factors, grid-region lookup |
| `lib/handler.js` | Upload parsing, limits and error handling |
| `api/extract.js` | Vercel function entry point |
| `server.js` | Local dev server |
| `public/index.html` | Demo walkthrough, live upload UI, contact section |
| `test/` | Verifier tests: real PDF text layer, stubbed AI answers |
| `scripts/` | Sample bill generators, build step, link-preview image source |

**Stack:** Node.js · Claude API (tool use) · pdf.js · Tesseract.js · Express (local) · Vercel Functions

## Run locally

```bash
npm install
ANTHROPIC_API_KEY=sk-ant-... npm start   # http://localhost:3000
npm test                                 # no API key needed
```

The tests run the real PDF text layer and verifier against a sample bill, with the AI's answer stubbed. They confirm that a made-up quote is rejected, a number that doesn't match its quote is rejected, and an unsupported region returns no total.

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
- Grid regions: California (CAMX), Arizona / New Mexico / El Paso (AZNM), most of Texas (ERCT), Florida (FRCC), Alaska (AKGD)
- Units: kWh of electricity, therms of natural gas
- Scanned PDFs without a text layer need to be uploaded as an image

**Next**
- Accuracy page: field-level results on a labeled set of real bills
- Full ZIP-to-subregion lookup from EPA's Power Profiler data
- Market-based Scope 2 using utility-specific emission rates
- Multi-bill uploads that roll up into an annual footprint

## Data sources

- **Electricity:** [EPA eGRID2023](https://www.epa.gov/egrid/summary-data), subregion total output CO₂e rates (rev. 2, June 2025). Location-based Scope 2.
- **Natural gas:** EPA GHG Emission Factors Hub, 5.31 kg CO₂e per therm (AR5 GWPs). Scope 1.

Results are estimates for planning and customer questionnaires, not third-party verified or assured figures.

## Work with me

Need a footprint from your company's utility bills? Email [jorge@jorgecoded.dev](mailto:jorge@jorgecoded.dev).

Built by [Jorge Rivero](https://jorgecoded.dev) · MIT License
