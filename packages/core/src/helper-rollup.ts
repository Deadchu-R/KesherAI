/**
 * Findings roll-up protocol for helpers (CH-2, docs/research/SYNTHESIS-2026-11-22.md).
 *
 * Helpers return free-form 15-line text today; this module defines a tight JSON schema
 * (`FindingsRollup`) that caps what enters the parent context at ~200-400 tokens, strips
 * helper tool logs from the parent history (they stay in the SSE stream only), and gives
 * local models a GBNF / JSON-schema constraint target. The hard ceiling is characters:
 * `ROLLUP_CHARS` ≈ 1,600 chars (~400 tokens); anything over is truncated before it reaches
 * the lead's messages.
 */

/** Hard ceiling for one roll-up in characters (~400 tokens). */
export const ROLLUP_CHARS = 1600;

/**
 * One helper's structured findings. All fields are optional so a partial or legacy
 * free-text report can be coerced into the shape without failing the parse.
 */
export interface FindingsRollup {
  /** Short summary (one or two sentences). */
  summary?: string;
  /** Concrete findings: file paths, symbols, numbers, quotes. Keep each item short. */
  items?: string[];
  /** Blockers, missing info or risks the lead should know. */
  blockers?: string[];
  /** Suggested next steps (only when the helper has a clear opinion). */
  next?: string[];
}

/**
 * Parses a helper's last answer into a roll-up. Accepts:
 * - a JSON object matching `FindingsRollup`;
 * - a fenced ```json ... ``` block containing such an object;
 * - plain text, which becomes `{ summary }` after trimming.
 *
 * The result is always serialized back through `formatRollup` so size limits apply.
 *
 * @param raw - The helper's last assistant text.
 * @returns A normalized roll-up (never throws).
 */
export function parseRollup(raw: string): FindingsRollup {
  const trimmed = (raw ?? "").replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
  if (!trimmed) return {};
  const json = extractJson(trimmed);
  if (json) {
    try {
      const obj = JSON.parse(json);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return normalize(obj as Record<string, unknown>);
      }
    } catch {
      // Fall through to plain-text handling.
    }
  }
  return { summary: trimmed.slice(0, ROLLUP_CHARS) };
}

/**
 * Serializes a roll-up to the compact text that enters the parent context. Enforces
 * `ROLLUP_CHARS` by truncating the whole output; field order keeps summary first so
 * truncation removes lower-priority tails.
 *
 * @param r - The roll-up.
 * @returns A compact string safe to inject into the lead's messages.
 */
export function formatRollup(r: FindingsRollup): string {
  const lines: string[] = [];
  if (r.summary) lines.push(r.summary);
  if (r.items?.length) lines.push(`- ${r.items.join("\n- ")}`);
  if (r.blockers?.length) lines.push(`Blockers: ${r.blockers.join("; ")}`);
  if (r.next?.length) lines.push(`Next: ${r.next.join("; ")}`);
  let out = lines.join("\n").trim();
  if (out.length > ROLLUP_CHARS) out = out.slice(0, ROLLUP_CHARS - 1) + "…";
  return out;
}

/**
 * Whether a helper model supports constrained JSON output (GBNF or JSON-schema).
 * Local llama.cpp servers do; cloud providers opt in per adapter. Default false.
 */
export function supportsConstrainedRollup(_modelId: string): boolean {
  // TODO(CH-2): wire to provider capability flags when available.
  return false;
}

/** JSON-schema for `FindingsRollup`, for providers that accept one. */
export const ROLLUP_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    items: { type: "array", items: { type: "string" } },
    blockers: { type: "array", items: { type: "string" } },
    next: { type: "array", items: { type: "string" } },
  },
} as const;

function extractJson(text: string): string | undefined {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence) return fence[1]!.trim();
  const brace = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (brace >= 0 && end > brace) return text.slice(brace, end + 1);
  return undefined;
}

function normalize(o: Record<string, unknown>): FindingsRollup {
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v.trim().slice(0, ROLLUP_CHARS) : undefined);
  const list = (v: unknown): string[] | undefined =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, 20)
      : undefined;
  return {
    summary: str(o.summary),
    items: list(o.items),
    blockers: list(o.blockers),
    next: list(o.next),
  };
}
