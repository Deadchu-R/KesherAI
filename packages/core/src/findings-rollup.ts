/** Leave room below 400 tokens for the helper's heading and delivery text. */
export const FINDINGS_MAX_TOKENS = 320;

/** The part of a helper's completion delivered to the lead model. */
export interface FindingsRollup {
  summary: string;
  actions_taken?: string;
  verification?: string;
}

/** Local llama.cpp constrains the report to this schema. */
export const FINDINGS_ROLLUP_SCHEMA = {
  title: "FindingsRollup",
  type: "object",
  required: ["summary"],
  additionalProperties: false,
  properties: {
    summary: { type: "string", description: "Outcome and key facts, with exact paths or references." },
    actions_taken: { type: "string", description: "Changes or findings the lead needs to act on." },
    verification: { type: "string", description: "Checks run, results and anything left open." },
  },
};

/** Normalize a structured or plain report and cap the serialized JSON by UTF-8 bytes.
 * @param value - Parsed model output or the helper's plain final answer.
 */
export function findingsRollup(value: unknown): string {
  const data = typeof value === "object" && value !== null ? value as Partial<FindingsRollup> : {};
  const report: FindingsRollup = { summary: "" };
  for (const key of ["summary", "verification", "actions_taken"] as const) {
    const input = key === "summary" && typeof value === "string" ? value : data[key];
    if (typeof input !== "string" || !input.trim()) continue;
    report[key] = "";
    for (const char of input.trim()) {
      report[key] += char;
      if (Buffer.byteLength(JSON.stringify(report)) > FINDINGS_MAX_TOKENS) {
        report[key] = report[key].slice(0, -char.length);
        break;
      }
    }
    if (key !== "summary" && !report[key]) delete report[key];
  }
  return JSON.stringify(report);
}
