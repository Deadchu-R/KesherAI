/**
 * The findings roll-up: what a helper hands back to the lead instead of free text or its tool log. A small JSON object
 * (200-400 tokens) with a hard ceiling. The helper's tool log goes to the SSE stream only, never into the parent history.
 */

/** The hard ceiling of one roll-up as the lead reads it (about 400 tokens at 4 characters each). */
export const ROLLUP_MAX_CHARS = 1600;

/** What a helper found, in a fixed shape. */
export interface FindingsRollup {
  /** One or two sentences: the answer. */
  summary: string;
  /** Short facts, each with where it came from when known. */
  findings: { text: string; where?: string }[];
  /** Files the helper changed or read that matter. */
  files: string[];
  /** What is still open or uncertain. */
  open: string[];
  /** Whether its own checks passed (undefined: not run). */
  checksPassed?: boolean;
}

/** The JSON schema for constrained output (llama.cpp json_schema / GBNF) on local helpers. */
export const FINDINGS_ROLLUP_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", maxLength: 400 },
    findings: { type: "array", maxItems: 6, items: { type: "object", properties: { text: { type: "string", maxLength: 200 }, where: { type: "string", maxLength: 100 } }, required: ["text"] } },
    files: { type: "array", maxItems: 8, items: { type: "string", maxLength: 120 } },
    open: { type: "array", maxItems: 4, items: { type: "string", maxLength: 160 } },
    checksPassed: { type: "boolean" },
  },
  required: ["summary", "findings", "files", "open"],
} as const;

const clip = (s: unknown, n: number): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");

/**
 * Reads a helper's answer as a roll-up. Tolerant: a fenced or surrounded JSON object works; anything else becomes a
 * roll-up whose summary is the clipped text, so a helper that ignores the schema still cannot flood the lead.
 *
 * @param raw - The helper's final text.
 * @returns A roll-up within the schema's limits.
 */
export function parseRollup(raw: string): FindingsRollup {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const o = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof o.summary === "string") {
        const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
        return {
          summary: clip(o.summary, 400),
          findings: list(o.findings).slice(0, 6).map((f) => {
            const x = (f ?? {}) as Record<string, unknown>;
            const where = clip(x.where, 100);
            return { text: clip(typeof f === "string" ? f : x.text, 200), ...(where ? { where } : {}) };
          }).filter((f) => f.text),
          files: list(o.files).slice(0, 8).map((f) => clip(f, 120)).filter(Boolean),
          open: list(o.open).slice(0, 4).map((f) => clip(f, 160)).filter(Boolean),
          ...(typeof o.checksPassed === "boolean" ? { checksPassed: o.checksPassed } : {}),
        };
      }
    } catch {
      // not JSON: fall through to the plain-text roll-up
    }
  }
  return { summary: clip(raw, 400), findings: [], files: [], open: [] };
}

/**
 * The roll-up as the lead's model reads it, never longer than ROLLUP_MAX_CHARS.
 *
 * @param r - The roll-up.
 * @returns Plain lines.
 */
export function renderRollup(r: FindingsRollup): string {
  const lines = [r.summary];
  for (const f of r.findings) lines.push(`- ${f.text}${f.where ? ` (${f.where})` : ""}`);
  if (r.files.length) lines.push(`Files: ${r.files.join(", ")}`);
  for (const o of r.open) lines.push(`Open: ${o}`);
  if (r.checksPassed !== undefined) lines.push(`Checks: ${r.checksPassed ? "passed" : "FAILED"}`);
  const text = lines.join("\n");
  return text.length > ROLLUP_MAX_CHARS ? `${text.slice(0, ROLLUP_MAX_CHARS - 1)}…` : text;
}

/**
 * Splits a helper's run: the roll-up goes to the parent history, the tool log only to the stream.
 *
 * @param finalText - The helper's last answer.
 * @param log - The helper's tool log lines.
 * @param stream - The SSE sink for the log.
 * @returns The text for the parent history.
 */
export function rollUpHelper(finalText: string, log: string[], stream: (line: string) => void): string {
  for (const line of log) stream(line);
  return renderRollup(parseRollup(finalText));
}
