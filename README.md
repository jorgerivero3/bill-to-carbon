# Utility bill → carbon report

Upload a utility bill, get an emissions report where every number traces back to the bill.

**AI reads. Code checks and calculates.** The model is only allowed to extract fields, and each one must quote the exact line it came from. Code then verifies those quotes, cross-checks the bill's own math, and does all emissions arithmetic from EPA factors.

## How it works

```
bill (PDF / PNG / JPG)
  │
  ├─ 1. Text layer        pdf.js (PDFs) or Tesseract OCR (images) → numbered lines + bounding boxes
  ├─ 2. Extract  [AI]     Claude fills a strict schema; every field = { value, exact quote, line number }
  ├─ 3. Verify   [code]   quote must exist on the cited line · number must appear in the quote
  │                       meter reads must add up · rate × usage must equal the charge
  │                       low OCR confidence or any failed check → flagged for human review
  ├─ 4. Calculate [code]  service ZIP → EPA eGRID subregion → CO₂e factor → kg CO₂e
  └─ 5. Report            each value links to its highlighted line on the original bill
```

A value the model can't point to on the page is rejected, not shown. Unsupported grid regions and units return no number instead of a guess.

| File | What it does |
|---|---|
| `lib/textlayer.js` | PDF text / OCR → numbered lines with boxes |
| `lib/extract.js` | The single model call (tool use with a fixed schema) |
| `lib/verify.js` | Quote checks, bill-math checks, review flags, emissions |
| `lib/factors.js` | EPA eGRID2023 (rev. 2) and natural gas factors, grid lookup |
| `server.js` | Express API, upload limits, per-IP and daily caps |
| `public/index.html` | Step-by-step sample demo + live upload UI |

## Run locally

```bash
npm install
ANTHROPIC_API_KEY=sk-... npm start     # http://localhost:3000
npm test                               # verifier tests on a sample PDF, no API key needed
npm run samples                        # regenerate the fictional sample bills in public/samples/
```

## Deploy on Replit

1. Import this repo into Replit.
2. Enable **Anthropic (Replit managed)** under AI Integrations. It sets `AI_INTEGRATIONS_ANTHROPIC_API_KEY` and `AI_INTEGRATIONS_ANTHROPIC_BASE_URL`, which `lib/extract.js` reads first. Usage bills to Replit credits at public API prices.
3. Publish with **Autoscale**.

Optional env: `MODEL` (default `claude-sonnet-4-6`), `DAILY_LIMIT` (default 100 uploads/day site-wide), `PER_IP_HOURLY` (default 5).

## Limits (v1)

- Grid regions: California (CAMX), Arizona / New Mexico / El Paso (AZNM), most of Texas (ERCT), Florida (FRCC), Alaska (AKGD). Full ZIP-level lookup is next.
- Units: kWh electricity, therms of natural gas.
- Scanned PDFs without a text layer: upload as an image instead.
- Uploads are processed in memory and never stored.

## Data sources

- Electricity: [EPA eGRID2023](https://www.epa.gov/egrid/summary-data), subregion total output CO₂e rates (rev. 2).
- Natural gas: EPA GHG Emission Factors Hub — 5.31 kg CO₂e per therm (AR5 GWPs).

Sample bills are fictional utilities and customers.

Built by [Jorge Rivero](https://jorgecoded.dev).
