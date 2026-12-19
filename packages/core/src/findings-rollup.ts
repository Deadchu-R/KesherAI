import { safeFileRef } from "@kesher/agent";
import { parseJsonAnswer } from "./ask-json.js";

/**
 * The findings roll-up (research CH-2, c-29 §3): what a helper hands back to the chat's model. The helper's whole report
 * and its tool steps stay on its card and in the event stream; the lead's context gets only a small typed object, held
 * under a hard ceiling of about {@link ROLLUP_TOKENS} tokens, so ten helpers do not fill the lead's window. A local
 * helper that forgets the object is asked once more with the JSON-schema grammar forced (delegate.ts).
 */

/** What one helper rolls up for the lead. */
export interface FindingsRollup {
  /** One or two sentences: the answer to the part it was given. */
  summary: string;
  /** The facts found, short sentences with exact names and numbers. */
  findings: string[];
  /** Files the findings rely on, relative to the project, optionally `path:line`. */
  files: string[];
  /** How sure the helper is, 0 (a guess) to 1 (checked). */
  confidence: number;
  /** What it could not settle. */
  open: string[];
}

/** The hard ceiling of what one helper adds to the lead's context (tokens, at about 4 characters each). */
export const ROLLUP_TOKENS = 400;

/** The ceiling of the roll-up's body in characters; the heading and the "rest" line fit in what is left. */
export const ROLLUP_CHARS = 1200;

/** Caps per field, so the rendered roll-up stays near 200-300 tokens. */
const LIMITS = { summary: 300, findings: 8, findingChars: 200, files: 10, fileChars: 120, open: 4, openChars: 160 } as const;

/** The JSON schema a local llama.cpp helper is held to (`jsonSchema` in a model turn). */
export const FINDINGS_ROLLUP_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    summary: { type: "string", maxLength: LIMITS.summary },
    findings: { type: "array", items: { type: "string", maxLength: LIMITS.findingChars }, maxItems: LIMITS.findings },
    files: { type: "array", items: { type: "string", maxLength: LIMITS.fileChars }, maxItems: LIMITS.files },
    confidence: { type: "number" },
    open: { type: "array", items: { type: "string", maxLength: LIMITS.openChars }, maxItems: LIMITS.open },
  },
  required: ["summary", "findings", "confidence"],
};

/** The shape as one line, for prompts. */
const SHAPE = '{"summary": "the answer in 1-2 sentences", "findings": ["short facts with exact paths, names, numbers"], "files": ["path/relative/to/project.ts:12"], "confidence": 0.0-1.0, "open": ["what you could not settle"]}';

/** What a helper is told about the end of its report. */
export const ROLLUP_INSTRUCTION = `End your report with a findings roll-up: one \`\`\`json block with ${SHAPE} (at most ${LIMITS.findings} findings). Only the roll-up reaches the assistant; the user sees the whole report.`;

/** The system prompt of the grammar-forced turn that rolls up a report the helper wrote without one. */
export const ROLLUP_REPAIR = `Turn the helper's report below into one JSON object: ${SHAPE}. Keep exact paths, names and numbers; at most ${LIMITS.findings} findings. Only the JSON, no other text.`;

/** Keeps the strings of an unknown array, trimmed, non-empty, cut to `chars`, at most `max` of them. */
function strings(v: unknown, max: number, chars: number): string[] {
  if (!Array.isArray(v)) return typeof v === "string" && v.trim() ? [v.trim().slice(0, chars)] : [];
  return v.filter((x): x is string => typeof x === "string").map((x) => x.replace(/\s+/g, " ").trim().slice(0, chars)).filter(Boolean).slice(0, max);
}

/**
 * Reads a roll-up from a value (a grammar-forced turn's arguments) or a report (its last ```json block, or the whole
 * text when it is one object).
 *
 * @param input - The report text, or an already parsed object.
 * @returns The cleaned roll-up, or undefined when there is none with a summary or a finding.
 */
export function parseRollup(input: unknown): FindingsRollup | undefined {
  let o: unknown = input;
  if (typeof input === "string") {
    const blocks = [...input.matchAll(/```json\s*([\s\S]*?)```/gi)];
    const last = blocks[blocks.length - 1];
    o = parseJsonAnswer(last ? last[1] : input.trim().startsWith("{") ? input : undefined);
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const r = o as Record<string, unknown>;
  const summary = typeof r.summary === "string" ? r.summary.replace(/\s+/g, " ").trim().slice(0, LIMITS.summary) : "";
  const findings = strings(r.findings, LIMITS.findings, LIMITS.findingChars);
  if (!summary && !findings.length) return undefined;
  const raw = typeof r.confidence === "number" ? r.confidence : Number(r.confidence);
  // A model that writes a percentage (85) means 0.85.
  const conf = Number.isFinite(raw) ? (raw > 1 ? raw / 100 : raw) : 0.5;
  return {
    summary,
    findings,
    files: strings(r.files ?? r.file_refs, LIMITS.files * 2, LIMITS.fileChars).filter(safeFileRef).slice(0, LIMITS.files),
    confidence: Math.round(Math.min(1, Math.max(0, conf)) * 100) / 100,
    open: strings(r.open ?? r.open_questions, LIMITS.open, LIMITS.openChars),
  };
}

/**
 * Cuts a text to at most `chars`, at the last line break in its last third when there is one.
 *
 * @returns The end (exclusive).
 */
export function cutAt(text: string, chars: number): number {
  if (text.length <= chars) return text.length;
  const nl = text.lastIndexOf("\n", chars);
  return nl > chars * 0.66 ? nl : chars;
}

/**
 * A roll-up as short lines for the lead, never longer than {@link ROLLUP_CHARS}.
 *
 * @param r - The roll-up.
 * @returns Summary, findings, files, confidence and open points.
 */
export function formatRollup(r: FindingsRollup): string {
  const head = r.summary ? [r.summary] : [];
  // Files and open points are capped first, so the confidence line always fits; findings fill what is left.
  const tail = [
    ...(r.files.length ? [`Files: ${r.files.join(", ")}`.slice(0, 300)] : []),
    `Confidence: ${r.confidence}`,
    ...(r.open.length ? [`Open: ${r.open.join("; ")}`.slice(0, 300)] : []),
  ];
  let room = ROLLUP_CHARS - [...head, ...tail].join("\n").length;
  const findings: string[] = [];
  for (const f of r.findings) {
    const line = `- ${f}`;
    if (line.length + 1 > room) break;
    findings.push(line);
    room -= line.length + 1;
  }
  return [...head, ...findings, ...tail].join("\n");
}

/**
 * What the lead reads of a helper's report: its roll-up when it wrote one, else the report's start, both under the
 * ceiling. The rest stays on the card and behind `helper_result` with `from`.
 *
 * @param report - The helper's whole report.
 * @returns The text, and where the rest of the report starts when the lead does not get all of it.
 */
export function rollupFor(report: string): { text: string; rest?: number } {
  const t = report.trim();
  const r = parseRollup(t);
  if (r) {
    const text = formatRollup(r);
    // The roll-up stands for the whole report: the rest is everything, read from the start when needed.
    return t.length > text.length ? { text, rest: 0 } : { text };
  }
  const end = cutAt(t, ROLLUP_CHARS);
  return end < t.length ? { text: t.slice(0, end), rest: end } : { text: t };
}

/** Rough tokens of a text (about 4 characters each), for the ceiling's check. */
export function roughTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
