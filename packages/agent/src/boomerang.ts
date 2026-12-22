/**
 * Boomerang sub-tasks (research 0a): a sub-task runs in its own context and returns to the parent only a short
 * summary plus a manifest of the files it changed. The raw transcript never flows back, so the parent context
 * stays small. A completion that is malformed (no summary, bad manifest, unsafe paths) is rejected.
 */
import { safeFileRef } from "./role-report.js";

/** What the parent keeps of a finished sub-task. */
export interface BoomerangResult {
  /** Short summary of what the sub-task did. */
  summary: string;
  /** Files the sub-task changed, relative to the project. */
  changedFiles: string[];
  /** Metadata about the run. */
  metadata: { taskId: string; status: "done" | "failed" };
}

/** Caps for a stored completion. */
export const BOOMERANG_LIMITS = { summaryChars: 2000, files: 100, refChars: 300 } as const;

/** JSON schema for a sub-task's completion. */
export const BOOMERANG_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    summary: { type: "string" },
    changed_files: { type: "array", items: { type: "string" } },
    status: { type: "string", enum: ["done", "failed"] },
  },
  required: ["summary", "changed_files"],
};

/**
 * Validates a sub-task completion.
 *
 * @param raw - The parsed completion (unknown shape).
 * @param taskId - The id of the sub-task, kept as metadata.
 * @returns The result, or an error text naming what is wrong.
 */
export function validateBoomerang(raw: unknown, taskId: string): { ok: true; result: BoomerangResult } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "completion must be an object" };
  const o = raw as Record<string, unknown>;
  const summary = typeof o.summary === "string" ? o.summary.trim() : "";
  if (!summary) return { ok: false, error: "summary is required" };
  if (summary.length > BOOMERANG_LIMITS.summaryChars) return { ok: false, error: "summary is too long" };
  const files = o.changed_files ?? o.changedFiles;
  if (!Array.isArray(files)) return { ok: false, error: "changed_files must be an array" };
  if (files.length > BOOMERANG_LIMITS.files) return { ok: false, error: "too many changed_files" };
  const seen = new Set<string>();
  for (const f of files) {
    if (typeof f !== "string" || f.length > BOOMERANG_LIMITS.refChars || !safeFileRef(f)) return { ok: false, error: "unsafe or invalid changed_files entry" };
    seen.add(f);
  }
  const status = o.status === undefined ? "done" : o.status;
  if (status !== "done" && status !== "failed") return { ok: false, error: "status must be done or failed" };
  return { ok: true, result: { summary, changedFiles: [...seen], metadata: { taskId, status } } };
}

/**
 * The only text of a sub-task that enters the parent context: summary, manifest and metadata.
 *
 * @param r - A validated result.
 * @returns A compact text block.
 */
export function boomerangForParent(r: BoomerangResult): string {
  const files = r.changedFiles.length ? r.changedFiles.map((f) => `- ${f}`).join("\n") : "- (none)";
  return `Sub-task ${r.metadata.taskId} (${r.metadata.status}): ${r.summary}\nChanged files:\n${files}`;
}
