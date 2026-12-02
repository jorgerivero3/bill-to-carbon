// Shared request logic for both the local Express server and the Vercel function.
import multer from "multer";
import { textLayer } from "./textlayer.js";
import { extractFields } from "./extract.js";
import { verify } from "./verify.js";

export const MAX_BYTES = 4 * 1024 * 1024; // Vercel functions reject request bodies over 4.5 MB
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 100);
const PER_IP_HOURLY = Number(process.env.PER_IP_HOURLY || 5);

// Files stay in memory and are never written to disk or kept after the response.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } }).single("bill");

// Best-effort abuse limits. On serverless these are per instance, so the real
// backstop is the monthly spend limit on the Anthropic workspace.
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

function parse(req, res) {
  return new Promise((resolve, reject) => upload(req, res, (err) => (err ? reject(err) : resolve(req.file))));
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export async function handleExtract(req, res) {
  const started = Date.now();
  if (req.method !== "POST") return send(res, 405, { error: "POST a file as form field 'bill'." });
  try {
    let file;
    try {
      file = await parse(req, res);
    } catch (err) {
      return send(res, 413, { error: err.code === "LIMIT_FILE_SIZE" ? "Files up to 4 MB only." : "Couldn't read that upload." });
    }
    if (!file) return send(res, 400, { error: "No file uploaded." });
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
    const blocked = allow(ip);
    if (blocked) return send(res, 429, { error: blocked });

    const layer = await textLayer(file.buffer, file.mimetype);
    const { fields, meta } = await extractFields(layer);
    const result = verify(fields, layer);
    const out = {
      ...result,
      fuel: result.derived.fuel.value,
      layer: { kind: layer.kind, pages: layer.pages, lineCount: layer.lines.length },
      run: { ...meta, totalMs: Date.now() - started },
    };
    console.log(JSON.stringify({ evt: "extract", kind: layer.kind, lines: layer.lines.length, state: result.state, blockers: result.issues.filter((i) => i.level === "blocker").length, reviews: result.issues.filter((i) => i.level === "review").length, ...out.run }));
    send(res, 200, out);
  } catch (err) {
    console.error(JSON.stringify({ evt: "extract_error", status: err.status || 500, message: err.message }));
    // Our own errors (bad file type, scanned PDF, too many pages) carry a safe message.
    // Anything from the AI provider (bad key, rate limit, outage) gets a generic one.
    const ours = err.status && !err.headers;
    const auth = err.status === 401 || err.status === 403;
    send(res, ours ? err.status : 502, {
      error: err.userMessage || (ours ? err.message : auth ? "The AI service isn't configured yet." : "The AI service is busy. Try again in a minute."),
    });
  }
}
