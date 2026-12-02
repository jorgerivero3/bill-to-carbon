// Shared test helpers: real PDF text layers for the sample bills, synthetic OCR layers,
// and stubbed AI answers. No test calls a model.
import fs from "node:fs";
import { textLayer } from "../lib/textlayer.js";

export const NOW = "2026-12-02"; // fixed clock so date checks are deterministic

export async function pdfLayer(name) {
  return textLayer(fs.readFileSync(`public/samples/${name}.pdf`), "application/pdf");
}

// A fake OCR layer: one entry per line, optional per-line confidence.
export function ocrLayer(lines, conf = {}) {
  return {
    kind: "image",
    pages: [{ width: 1000, height: 1400 }],
    lines: lines.map((text, i) => ({ id: i + 1, text, page: 0, conf: conf[i + 1] ?? 0.96, box: { x: 10, y: 20 * i, w: 500, h: 18 } })),
  };
}

export const lineWith = (layer, s) => {
  const l = layer.lines.find((x) => x.text.includes(s));
  if (!l) throw new Error(`No line contains “${s}”`);
  return l.id;
};

export const clone = (o) => JSON.parse(JSON.stringify(o));
