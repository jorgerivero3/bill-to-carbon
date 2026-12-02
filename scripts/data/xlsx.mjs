// Minimal, dependency-free XLSX reader for the dataset build script.
// Reads the zip container with node:zlib and pulls cell values out of the sheet XML.
// Only what the EPA workbooks need: shared strings, inline strings, numbers, cached formula results.
import zlib from "node:zlib";

function entries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file (no end-of-central-directory record).");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt zip central directory.");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    out.set(name, { method, csize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function readEntry(buf, e) {
  const nameLen = buf.readUInt16LE(e.local + 26), extraLen = buf.readUInt16LE(e.local + 28);
  const start = e.local + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + e.csize);
  if (e.method === 0) return raw.toString("utf8");
  if (e.method === 8) return zlib.inflateRawSync(raw).toString("utf8");
  throw new Error(`Unsupported zip compression method ${e.method}.`);
}

const decode = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const texts = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join("");

const colIndex = (ref) => {
  const letters = ref.match(/^[A-Z]+/)[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export function openWorkbook(buf) {
  const zip = entries(buf);
  const file = (name) => {
    const e = zip.get(name);
    if (!e) throw new Error(`Workbook part missing: ${name}`);
    return readEntry(buf, e);
  };
  const shared = zip.has("xl/sharedStrings.xml")
    ? [...file("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]))
    : [];
  const rels = new Map([...file("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((m) => {
    const id = m[0].match(/\bId="([^"]+)"/)[1];
    const target = m[0].match(/\bTarget="([^"]+)"/)[1];
    return [id, target.startsWith("/") ? target.slice(1) : `xl/${target}`];
  }));
  const sheets = new Map([...file("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const name = decode(m[0].match(/\bname="([^"]+)"/)[1]);
    const rid = m[0].match(/\br:id="([^"]+)"/)[1];
    return [name, rels.get(rid)];
  }));

  return {
    sheetNames: [...sheets.keys()],
    // Returns rows as sparse arrays of cell values (string | number | boolean | null), 0-based columns.
    rows(sheetName) {
      const path = sheets.get(sheetName);
      if (!path) throw new Error(`Sheet not found: ${sheetName}`);
      const xml = file(path);
      const rows = [];
      for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
        const r = Number(rm[1].match(/\br="(\d+)"/)[1]) - 1;
        const row = [];
        for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const attrs = cm[1], body = cm[2] || "";
          const ref = attrs.match(/\br="([A-Z]+\d+)"/);
          if (!ref) continue;
          const t = (attrs.match(/\bt="([^"]+)"/) || [])[1];
          const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          let val = null;
          if (t === "s") val = v === undefined ? null : shared[Number(v)];
          else if (t === "inlineStr") val = texts(body);
          else if (t === "str" || t === "e") val = v === undefined ? null : decode(v);
          else if (t === "b") val = v === "1";
          else if (v !== undefined) val = Number(v);
          row[colIndex(ref[1])] = val;
        }
        rows[r] = row;
      }
      return rows;
    },
  };
}

// Excel serial date (1900 system) -> YYYY-MM-DD
export function excelDate(serial) {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  return new Date(ms).toISOString().slice(0, 10);
}
