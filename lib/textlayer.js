// Turns an uploaded bill into numbered text lines, each with a bounding box.
// PDFs with a text layer use pdf.js (exact, confidence 1). Images use OCR (Tesseract).
// The AI only ever sees these lines, and must quote them back, so every value
// it returns can be located on the page.

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const MAX_PAGES = 3;

export async function textLayer(buffer, mimetype) {
  if (mimetype === "application/pdf") return pdfLines(buffer);
  if (/^image\/(png|jpe?g|webp)$/.test(mimetype)) return ocrLines(buffer);
  throw httpError(415, "Upload a PDF, PNG or JPG.");
}

async function pdfLines(buffer) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false }).promise;
  if (doc.numPages > MAX_PAGES) throw httpError(413, `Bills up to ${MAX_PAGES} pages only.`);
  const pages = [];
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    pages.push({ width: vp.width, height: vp.height });
    const { items } = await page.getTextContent();
    const words = items
      .filter((it) => it.str && it.str.trim())
      .map((it) => {
        const [, , , , x, yBase] = it.transform;
        const h = it.height || Math.abs(it.transform[3]) || 10;
        return { text: it.str, x, y: vp.height - yBase - h, w: it.width, h };
      });
    for (const ln of groupRows(words)) lines.push({ ...ln, page: p - 1, conf: 1 });
  }
  if (!lines.length) throw httpError(422, "This PDF has no text layer (it's a scan). Upload it as a PNG or JPG photo instead.");
  return { kind: "pdf", pages, lines: number(lines) };
}

// Group text items into visual rows by vertical overlap, then sort left to right.
function groupRows(words) {
  words.sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const w of words) {
    const mid = w.y + w.h / 2;
    const row = rows.find((r) => mid > r.y && mid < r.y + r.h);
    if (row) row.items.push(w), (row.h = Math.max(row.y + row.h, w.y + w.h) - row.y);
    else rows.push({ y: w.y, h: w.h, items: [w] });
  }
  return rows.map((r) => {
    r.items.sort((a, b) => a.x - b.x);
    const x0 = Math.min(...r.items.map((i) => i.x));
    const x1 = Math.max(...r.items.map((i) => i.x + i.w));
    let text = "";
    let prevEnd = null;
    for (const i of r.items) {
      if (prevEnd !== null && i.x - prevEnd > 1.5) text += "  ";
      text += i.text;
      prevEnd = i.x + i.w;
    }
    return { text: text.replace(/\s+$/, ""), box: { x: x0, y: r.y, w: x1 - x0, h: r.h } };
  });
}

let workerPromise;
async function ocrLines(buffer) {
  const { createWorker } = await import("tesseract.js");
  // Serverless file systems are read-only except /tmp, where OCR language data is cached.
  workerPromise ||= createWorker("eng", 1, { cachePath: process.env.VERCEL ? "/tmp" : undefined });
  const worker = await workerPromise;
  const { data } = await worker.recognize(buffer);
  const raw = data.lines?.length ? data.lines : (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  const lines = raw
    .filter((l) => l.text.trim())
    .map((l) => ({
      text: l.text.trim(),
      page: 0,
      conf: Math.round(l.confidence) / 100,
      box: { x: l.bbox.x0, y: l.bbox.y0, w: l.bbox.x1 - l.bbox.x0, h: l.bbox.y1 - l.bbox.y0 },
    }));
  if (!lines.length) throw httpError(422, "Couldn't find any text in this image. Try a sharper photo.");
  return { kind: "image", pages: [{ width: data.imageWidth || null, height: data.imageHeight || null }], lines: number(lines) };
}

function number(lines) {
  return lines.map((l, i) => ({ id: i + 1, ...l }));
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
