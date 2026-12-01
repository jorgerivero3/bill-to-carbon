import express from "express";
import multer from "multer";
import { textLayer } from "./lib/textlayer.js";
import { extractFields, MODEL } from "./lib/extract.js";
import { verify } from "./lib/verify.js";

const PORT = process.env.PORT || 3000;
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 100); // whole site, protects AI spend
const PER_IP_HOURLY = Number(process.env.PER_IP_HOURLY || 5);

const app = express();
app.set("trust proxy", true);
app.use(express.static("public", { extensions: ["html"] }));
app.use("/vendor/pdfjs", express.static("node_modules/pdfjs-dist/build", { maxAge: "7d" }));

// Files stay in memory and are never written to disk or kept after the response.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

let day = today(), used = 0;
const perIp = new Map();
function today() { return new Date().toISOString().slice(0, 10); }
function allow(ip) {
  if (today() !== day) (day = today()), (used = 0), perIp.clear();
  if (used >= DAILY_LIMIT) return "The demo has hit today's upload limit. Try the sample bills, or come back tomorrow.";
  const hour = Date.now() - 3600_000;
  const hits = (perIp.get(ip) || []).filter((t) => t > hour);
  if (hits.length >= PER_IP_HOURLY) return "That's a lot of bills! Please wait an hour before uploading more.";
  hits.push(Date.now());
  perIp.set(ip, hits);
  used++;
  return null;
}

app.post("/api/extract", upload.single("bill"), async (req, res) => {
  const started = Date.now();
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded." });
    const blocked = allow(req.ip);
    if (blocked) return res.status(429).json({ error: blocked });

    const layer = await textLayer(req.file.buffer, req.file.mimetype);
    const { fields, meta } = await extractFields(layer);
    const result = verify(fields, layer);

    const out = {
      ...result,
      fuel: fields.fuel,
      layer: { kind: layer.kind, pages: layer.pages, lineCount: layer.lines.length },
      run: { ...meta, totalMs: Date.now() - started },
    };
    console.log(JSON.stringify({ evt: "extract", kind: layer.kind, lines: layer.lines.length, flags: result.flags.length, ...out.run }));
    res.json(out);
  } catch (err) {
    console.error(JSON.stringify({ evt: "extract_error", status: err.status || 500, message: err.message }));
    res.status(err.status || 500).json({ error: err.status ? err.message : "Something went wrong reading that bill." });
  }
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) return res.status(413).json({ error: "Files up to 5 MB only." });
  res.status(500).json({ error: "Something went wrong." });
});

app.get("/api/health", (_req, res) => res.json({ ok: true, model: MODEL, uploadsToday: used, dailyLimit: DAILY_LIMIT }));

app.listen(PORT, "0.0.0.0", () => console.log(`bill-to-carbon on :${PORT} (model ${MODEL})`));
