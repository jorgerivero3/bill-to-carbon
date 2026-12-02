// The only AI step: read numbered bill lines and return fields, each with an exact quote
// and the line number it came from. The model never calculates emissions.

import Anthropic from "@anthropic-ai/sdk";

// Reads ANTHROPIC_API_KEY from the environment (set it in Vercel → Settings → Environment Variables).
// ANTHROPIC_BASE_URL is optional and only used for testing against a stand-in server.
let client;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) throw Object.assign(new Error("ANTHROPIC_API_KEY is not set."), { status: 503, userMessage: "The AI service isn't configured yet." });
  return (client ||= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL || undefined }));
}
export const MODEL = process.env.MODEL || "claude-sonnet-4-6";

const cited = (valueSchema, extra = {}) => ({
  type: "object",
  properties: {
    value: valueSchema,
    quote: { type: "string", description: "Exact text copied from ONE numbered line, character for character. Do not paraphrase or fix typos." },
    line: { type: "integer", description: "The number of the line the quote was copied from." },
    ...extra,
  },
  required: ["value", "quote", "line"],
});

const TOOL = {
  name: "record_bill",
  description: "Record the fields read from a utility bill. Every field must cite the line it came from. Use null for value, quote and line if a field is not on the bill.",
  input_schema: {
    type: "object",
    properties: {
      fuel: { type: "string", enum: ["electricity", "natural_gas", "other"] },
      utility: cited({ type: ["string", "null"] }),
      service_address: cited({ type: ["string", "null"], description: "Service address as printed (street optional). Quote the line that holds the service ZIP, usually with city and state." }, {
        state: { type: ["string", "null"], description: "Two-letter US state of the SERVICE address (not the utility's mailing address). Cross-check only; code reads the state from the quote." },
        zip: { type: ["string", "null"], description: "5-digit ZIP of the service address. Cross-check only; code reads the ZIP from the quote." },
      }),
      period_start: cited({ type: ["string", "null"], description: "YYYY-MM-DD" }),
      period_end: cited({ type: ["string", "null"], description: "YYYY-MM-DD" }),
      usage: cited({ type: ["number", "null"], description: "Total energy used this billing period, exactly as printed (same digits and decimals), as a plain number. Negative only if printed as negative." }, {
        unit: { type: ["string", "null"], enum: ["kWh", "therms", "CCF", "other", null] },
      }),
      previous_read: cited({ type: ["number", "null"] }),
      current_read: cited({ type: ["number", "null"] }),
      meter_multiplier: cited({ type: ["number", "null"], description: "Meter multiplier (constant) if printed, else null." }),
      rate_per_unit: cited({ type: ["number", "null"], description: "Energy charge per unit in dollars, if a single rate is shown." }),
      usage_charge: cited({ type: ["number", "null"], description: "Dollar charge for that usage line, if shown." }),
    },
    required: ["fuel", "utility", "service_address", "period_start", "period_end", "usage"],
  },
};

const SYSTEM = `You read US utility bills. You are given the bill's text as numbered lines.
Fill in record_bill. Rules:
- Copy each quote exactly from a single line. The quote must contain the value exactly as printed.
- Numbers: return the printed number exactly. Do not round, add or drop digits.
- Dates: return YYYY-MM-DD for the date printed in the quote.
- Usage is the total for this billing period (not a previous month, an average, last year, or a yearly total). Include the unit in the quote when it is on the same line.
- The service address is where energy was used, not the utility's remittance or the customer's mailing address. Quote the line with its city, state and ZIP.
- Only give a rate and usage charge if the bill shows a single rate for all usage; otherwise null.
- If something is missing or unreadable, use null. Never guess.`;

export async function extractFields(layer) {
  const text = layer.lines.map((l) => `${l.id}: ${l.text}`).join("\n");
  const started = Date.now();
  const res = await getClient().messages.create({
    model: MODEL,
    max_tokens: 1500,
    system: SYSTEM,
    tools: [TOOL],
    tool_choice: { type: "tool", name: TOOL.name },
    messages: [{ role: "user", content: `Bill text:\n\n${text}` }],
  });
  const call = res.content.find((c) => c.type === "tool_use");
  if (!call) throw new Error("Model returned no fields.");
  return {
    fields: call.input,
    meta: { model: res.model, ms: Date.now() - started, inputTokens: res.usage?.input_tokens, outputTokens: res.usage?.output_tokens },
  };
}
