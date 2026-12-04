/**
 * The typed contract between the roles of a model team (research 1.12, "models talking to each other"): every role
 * that hands work on (a fan-out worker, a critic) answers with the same small JSON object, so the next role gets
 * facts instead of prose and a person can inspect every hop afterwards. The parser is tolerant of what small local
 * models really write (fences, prose around the object, snake_case or camelCase) and strict about what it keeps:
 * capped lengths and counts, a confidence clamped to 0-1, and file references that stay inside the project (no
 * absolute paths, no `..`, no control characters), because the reports are model output and may be shown or stored.
 */

/** What one role reports to the next. */
export interface RoleReport {
  /** The facts found or the points made, short sentences. */
  findings: string[];
  /** Files the findings rely on, relative to the project, optionally `path:line`. */
  fileRefs: string[];
  /** How sure the role is, 0 (a guess) to 1 (checked). */
  confidence: number;
  /** What the role could not settle and the next one should look at. */
  openQuestions: string[];
}

/** Caps that keep a stored or relayed report small. */
export const ROLE_REPORT_LIMITS = { findings: 12, findingChars: 500, fileRefs: 20, refChars: 300, questions: 6, questionChars: 300 } as const;

/** The JSON schema a local llama.cpp server can be held to (`jsonSchema` in a model turn); keys as the models write them. */
export const ROLE_REPORT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    findings: { type: "array", items: { type: "string" } },
    file_refs: { type: "array", items: { type: "string" } },
    confidence: { type: "number" },
    open_questions: { type: "array", items: { type: "string" } },
  },
  required: ["findings", "confidence"],
};

/** The instruction every role gets for its answer. */
export const ROLE_REPORT_INSTRUCTION =
  'Answer with only one JSON object: {"findings": [short sentences], "file_refs": ["path/relative/to/project.ts:12"], "confidence": 0.0-1.0, "open_questions": [what you could not settle]}. No text outside the JSON.';

/**
 * Finds the first balanced `{...}` object in a text (models wrap JSON in fences or talk around it) and parses it.
 *
 * @param text - A model's answer.
 * @returns The parsed plain object, or undefined.
 */
function firstObject(text: string): Record<string, unknown> | undefined {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i]!;
      if (inString) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          const v: unknown = JSON.parse(text.slice(start, i + 1));
          if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
        } catch { /* not JSON: try the next brace */ }
        break;
      }
    }
  }
  return undefined;
}

/** True for a project-relative file reference: no absolute path, no home, no `..`, no control characters. */
export function safeFileRef(ref: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (!ref || /[\u0000-\u001f\u007f]/.test(ref)) return false;
  if (/^([/\\~]|[a-zA-Z]:)/.test(ref)) return false;
  return !ref.split(/[/\\]/).includes("..");
}

/** Keeps the strings of an unknown array, trimmed, non-empty, cut to `chars`, at most `max` of them. */
function strings(v: unknown, max: number, chars: number): string[] {
  if (!Array.isArray(v)) return typeof v === "string" && v.trim() ? [v.trim().slice(0, chars)] : [];
  return v.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, chars)).filter(Boolean).slice(0, max);
}

/**
 * Reads a role's answer as a report.
 *
 * @param text - What the role wrote.
 * @returns The cleaned report, or undefined when there is no JSON object with at least one finding.
 */
export function parseRoleReport(text: string): RoleReport | undefined {
  const o = firstObject(text);
  if (!o) return undefined;
  const L = ROLE_REPORT_LIMITS;
  const findings = strings(o.findings, L.findings, L.findingChars);
  if (!findings.length) return undefined;
  const rawConf = typeof o.confidence === "number" ? o.confidence : typeof o.confidence === "string" ? Number(o.confidence) : Number.NaN;
  // A model that writes a percentage (85) means 0.85.
  const conf = Number.isFinite(rawConf) ? (rawConf > 1 ? rawConf / 100 : rawConf) : 0.5;
  return {
    findings,
    fileRefs: strings(o.file_refs ?? o.fileRefs, L.fileRefs * 2, L.refChars).filter(safeFileRef).slice(0, L.fileRefs),
    confidence: Math.round(Math.min(1, Math.max(0, conf)) * 100) / 100,
    openQuestions: strings(o.open_questions ?? o.openQuestions, L.questions, L.questionChars),
  };
}

/**
 * A report from whatever the role wrote: the parsed one, or (a model that ignored the format) the plain text as a
 * single low-confidence finding, so a hop is never lost.
 *
 * @param text - What the role wrote.
 * @returns A report; empty text gives no findings and confidence 0.
 */
export function roleReportOrText(text: string): RoleReport {
  const parsed = parseRoleReport(text);
  if (parsed) return parsed;
  const t = text.trim().slice(0, ROLE_REPORT_LIMITS.findingChars);
  return { findings: t ? [t] : [], fileRefs: [], confidence: t ? 0.3 : 0, openQuestions: [] };
}

/**
 * A report as short text for the next role's prompt (about a third of the size of the JSON).
 *
 * @param r - The report.
 * @returns Lines: findings, files, confidence, open questions.
 */
export function formatRoleReport(r: RoleReport): string {
  return [
    ...r.findings.map((f) => `- ${f}`),
    ...(r.fileRefs.length ? [`Files: ${r.fileRefs.join(", ")}`] : []),
    `Confidence: ${r.confidence}`,
    ...(r.openQuestions.length ? ["Open:", ...r.openQuestions.map((q) => `- ${q}`)] : []),
  ].join("\n");
}
