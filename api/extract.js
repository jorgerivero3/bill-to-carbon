// Vercel function: POST /api/extract
import { handleExtract } from "../lib/handler.js";

export default function handler(req, res) {
  return handleExtract(req, res);
}
