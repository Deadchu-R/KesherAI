/**
 * Pure parts of the review pane (pages/ReviewPane.tsx; WORK_LIST 04): how a diff line is coloured, the words for the
 * owner's answer, and the chat item the `task_review_status` tool opens. No React here, so it is tested on its own.
 */
import type { OwnerReview, ReviewDecision, ReviewFile } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/** The kind of the chat surface (card and panel). */
export const REVIEW_KIND = "task-review";

/** The class of one diff line: added, removed, hunk header or plain. */
export function diffLineClass(line: string): "dp" | "dm" | "dh" | "" {
  if (line.startsWith("@@")) return "dh";
  if (line.startsWith("+")) return "dp";
  if (line.startsWith("-")) return "dm";
  return "";
}

/** A file's status word (Hebrew or English). */
export function fileStatusWord(f: Pick<ReviewFile, "status" | "binary">, he: boolean): string {
  if (f.binary) return he ? "בינארי, לא מוצג" : "binary, not shown";
  const w = { added: ["חדש", "new"], deleted: ["נמחק", "deleted"], renamed: ["שונה שם", "renamed"], modified: ["שונה", "changed"] }[f.status];
  return he ? w[0]! : w[1]!;
}

/** The owner's answer as a short line ("Approved", "Asked for changes: ..."). */
export function decisionLine(d: Pick<OwnerReview, "decision" | "note">, he: boolean): string {
  const word: Record<ReviewDecision, [string, string]> = { approved: ["אושר", "Approved"], rejected: ["נדחה", "Rejected"], changes: ["ביקשת שינויים", "Asked for changes"] };
  const w = word[d.decision][he ? 0 : 1];
  return d.note ? `${w}: ${d.note.slice(0, 120)}` : w;
}

/**
 * The review item a successful `task_review_status` step made (the task id kept as the card's data), or undefined.
 *
 * @param tool - The step's tool.
 * @param ok - Whether it worked.
 * @param extra - The step's surface data (`{ kind, data: { at, taskId } }`).
 */
export function reviewFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "task_review_status" || !ok || extra?.surface?.kind !== REVIEW_KIND) return undefined;
  const raw = extra.surface.data as { taskId?: unknown } | undefined;
  const taskId = typeof raw?.taskId === "string" && /^[\w-]{1,64}$/.test(raw.taskId) ? raw.taskId : undefined;
  return taskId ? { kind: REVIEW_KIND, id: `review-${taskId}`, title: `Review ${taskId}`, data: JSON.stringify({ taskId }) } : undefined;
}

/** The task id a review item carries, or undefined. */
export function reviewTaskId(data: string | undefined): string | undefined {
  try {
    const id = (JSON.parse(data ?? "") as { taskId?: unknown }).taskId;
    return typeof id === "string" && /^[\w-]{1,64}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
