// Local development server. In production, Vercel serves public/ and api/extract.js.
import express from "express";
import { handleExtract } from "./lib/handler.js";
import { MODEL } from "./lib/extract.js";

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.static("public", { extensions: ["html"] }));
app.use("/vendor/pdfjs", express.static("node_modules/pdfjs-dist/build"));
app.post("/api/extract", handleExtract);
app.get("/api/health", (_req, res) => res.json({ ok: true, model: MODEL }));
app.listen(PORT, () => console.log(`bill-to-carbon on http://localhost:${PORT} (model ${MODEL})`));
