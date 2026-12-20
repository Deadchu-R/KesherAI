/**
 * Boomerang mode's return (r-20261205-236): a delegated sub-task hands back a short summary, the files it changed and
 * an optional next step, never its transcript, so the lead's context stays small. Used by the `delegate` tool's
 * helpers (packages/core/src/delegate.ts): their report is read as this shape when it is one, else cut to a summary.
 */

/** How a sub-task ended. */
export type BoomerangStatus = "done" | "partial" | "failed" | "blocked";

/** The summary-only return of one sub-task. */
export interface BoomerangReturn {
  status: BoomerangStatus;
  /** What was done and found, at most {@link BOOMERANG_SUMMARY_MAX} characters. */
  summary: string;
  /** Files changed or written (relative paths, `/` separators), at most {@link BOOMERANG_FILES_MAX}. */
  files: string[];
  /** What the lead should do next, when the sub-task has a suggestion. */
  next?: string;
}

/** The longest summary kept. */
export const BOOMERANG_SUMMARY_MAX = 1200;
/** The most files kept. */
export const BOOMERANG_FILES_MAX = 50;
const STATUSES: readonly BoomerangStatus[] = ["done", "partial", "failed", "blocked"];

/** The instruction a helper gets so its final answer is this shape. */
export const BOOMERANG_RULE = `End with ONLY a JSON object, no other text: {"status":"done|partial|failed|blocked","summary":"<= ${BOOMERANG_SUMMARY_MAX} characters: what you did and found","files":["relative/path"],"next":"optional next step"}.`;

/** A checked return, or the reasons it is not one. */
export type BoomerangCheck = { ok: true; value: BoomerangReturn } | { ok: false; errors: string[] };

/**
 * Checks a value against the summary-only schema (strict: unknown keys, a long summary or a bad path are errors).
 *
 * @param v - The parsed value.
 * @returns The return, or the errors.
 */
export function validateBoomerang(v: unknown): BoomerangCheck {
  const errors: string[] = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, errors: ["not an object"] };
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["status", "summary", "files", "next"].includes(k)) errors.push(`unknown key "${k}"`);
  if (!STATUSES.includes(o.status as BoomerangStatus)) errors.push("status must be done, partial, failed or blocked");
  if (typeof o.summary !== "string" || !o.summary.trim()) errors.push("summary must be a non-empty string");
  else if (o.summary.length > BOOMERANG_SUMMARY_MAX) errors.push(`summary is longer than ${BOOMERANG_SUMMARY_MAX} characters`);
  if (!Array.isArray(o.files)) errors.push("files must be a list");
  else {
    if (o.files.length > BOOMERANG_FILES_MAX) errors.push(`more than ${BOOMERANG_FILES_MAX} files`);
    for (const f of o.files) if (!safePath(f)) errors.push(`bad file path ${JSON.stringify(f).slice(0, 80)}`);
  }
  if (o.next !== undefined && (typeof o.next !== "string" || o.next.length > BOOMERANG_SUMMARY_MAX)) errors.push("next must be a short string");
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { status: o.status as BoomerangStatus, summary: (o.summary as string).trim(), files: (o.files as string[]).map((f) => f.replace(/\\/g, "/")), ...(typeof o.next === "string" && o.next.trim() ? { next: o.next.trim() } : {}) } };
}

/** A relative path inside the project: no drive, no leading slash, no `..`. */
function safePath(f: unknown): f is string {
  if (typeof f !== "string" || !f.trim() || f.length > 300) return false;
  const p = f.replace(/\\/g, "/");
  return !p.startsWith("/") && !/^[A-Za-z]:/.test(p) && !p.split("/").includes("..");
}

/**
 * Reads a helper's final text as a return: the last JSON object in it (a ```json fence or a bare object) when it
 * passes {@link validateBoomerang}.
 *
 * @param text - The helper's final answer.
 * @returns The return, or undefined when the text holds none.
 */
export function parseBoomerang(text: string): BoomerangReturn | undefined {
  const fence = [...text.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)].map((m) => m[1]!);
  const start = text.lastIndexOf("{\"status\"");
  const bare = start >= 0 ? [text.slice(start, text.lastIndexOf("}") + 1)] : [];
  for (const c of [...fence.reverse(), ...bare]) {
    try {
      const r = validateBoomerang(JSON.parse(c));
      if (r.ok) return r.value;
    } catch {
      /* not JSON */
    }
  }
  return undefined;
}

/**
 * A return from any final text: the parsed shape, else the text cut to a summary (the transcript never goes back).
 *
 * @param text - The helper's final answer.
 * @param status - The status when the text holds no return (the run's own state).
 * @param files - The files the run changed, when known (used when the text holds no list).
 * @returns The return.
 */
export function toBoomerang(text: string, status: BoomerangStatus, files: readonly string[] = []): BoomerangReturn {
  const parsed = parseBoomerang(text);
  if (parsed) return parsed.files.length || !files.length ? parsed : { ...parsed, files: files.slice(0, BOOMERANG_FILES_MAX).map((f) => f.replace(/\\/g, "/")) };
  const t = text.trim();
  const summary = t.length > BOOMERANG_SUMMARY_MAX ? `${t.slice(0, BOOMERANG_SUMMARY_MAX - 1)}…` : t || "(no answer)";
  return { status, summary, files: files.slice(0, BOOMERANG_FILES_MAX).map((f) => f.replace(/\\/g, "/")) };
}

/**
 * The return as the lead reads it.
 *
 * @param r - The return.
 * @returns "Status: done\nSummary…\nFiles: a, b\nNext: …".
 */
export function boomerangText(r: BoomerangReturn): string {
  return [`Status: ${r.status}`, r.summary, r.files.length ? `Files: ${r.files.join(", ")}` : "Files: none", ...(r.next ? [`Next: ${r.next}`] : [])].join("\n");
}
