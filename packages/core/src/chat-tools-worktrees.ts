/**
 * The chat's `worktree_cleanup` tool (r-20261215-10): lists, and on the owner's yes removes, the task worktrees (and
 * their branches) that lose nothing: merged into main, empty, or exact duplicates (worktree-cleanup.ts). The
 * preview is read-only; the removal asks first. A folder a task still uses, uncommitted files and commits main does not
 * have are never touched (the same rules as the automatic cleanup).
 */
import { basename } from "node:path";
import type { AgentTool } from "@kesher/agent";
import type { InboxState } from "@kesher/shared";
import type { CleanupResult, RecoverResult } from "./worktree-cleanup.js";

/** What the tool needs from the task inbox. */
export interface WorktreeChatOps {
  /** Runs the cleanup (a dry run only lists). */
  cleanup(dryRun: boolean): Promise<CleanupResult>;
  /** Gives a branch that still exists a worktree again. */
  recover(branch: string): Promise<RecoverResult>;
  /** The last cleanup that ran (absent: none was recorded). */
  last?(): LastCleanup | undefined;
}

/** The record the task inbox keeps of its last cleanup. */
type LastCleanup = NonNullable<InboxState["cleanup"]>;

/**
 * The line about the last cleanup that ran.
 *
 * @param c - Its record.
 */
export function lastCleanupText(c: LastCleanup): string {
  return `Last automatic run ${new Date(c.at).toISOString()}: removed ${c.removed} (${c.merged} merged, ${c.empty} empty, ${c.duplicate} duplicate), kept ${c.kept}.`;
}

/**
 * The answer text: one line per worktree, with the reason, and the count kept.
 *
 * @param r - What the cleanup did or would do.
 */
export function cleanupText(r: CleanupResult): string {
  if (!r.removed.length) return `Nothing to clean: ${r.kept} worktrees kept. אין מה לנקות.`;
  const lines = r.removed.map((i) => `- ${basename(i.path)}${i.branch ? ` (${i.branch})` : ""}: ${i.reason}`);
  return `${r.dryRun ? "Would remove" : "Removed"} ${r.removed.length} worktrees (${r.kept} kept):\n${lines.join("\n")}`;
}

/**
 * The answer text of a recovery.
 *
 * @param r - What the recovery did.
 */
export function recoverText(r: RecoverResult): string {
  return r.ok ? `Recovered ${r.branch} (from ${r.from}) into ${r.path}.` : `Not recovered (${r.branch}): ${r.reason}. לא שוחזר.`;
}

/**
 * Offers the worktree cleanup in chat.
 *
 * @param ops - The task inbox's cleanup.
 * @returns The chat tools.
 */
export function worktreeChatTools(ops: WorktreeChatOps): AgentTool[] {
  return [
    {
      risk: "write",
      // Only the removal asks; the preview is read-only.
      askFirst: (input) => (input.action === "clean" ? "Remove the merged, empty and duplicate task worktrees and their branches. מחיקת עצי עבודה ממוזגים, ריקים וכפולים." : input.action === "recover" ? `Make a worktree again for the branch ${String(input.branch ?? "")}. יצירת עץ עבודה מחדש לענף.` : undefined),
      spec: {
        name: "worktree_cleanup",
        description: "Clean the task worktrees of this repo. action \"preview\" (default) lists what would go and what the last automatic run removed; \"clean\" removes only worktrees whose branch is already in main, that are empty (no commit of their own, clean folder) or exact duplicates of another run. Never touches uncommitted files, unmerged commits or a task that is running. action \"recover\" with \"branch\" gives a removed worktree's branch a folder again, only if the branch still exists locally or on origin. ניקוי עצי עבודה של משימות.",
        inputSchema: { type: "object", properties: { action: { type: "string", enum: ["preview", "clean", "recover"] }, branch: { type: "string", description: "The branch to recover (action recover)." } }, additionalProperties: false },
      },
      async run(input) {
        if (input.action !== undefined && input.action !== "preview" && input.action !== "clean" && input.action !== "recover") throw new Error('action must be "preview", "clean" or "recover". הפעולה חייבת להיות preview, clean או recover.');
        if (input.action === "recover") {
          if (typeof input.branch !== "string" || !input.branch.trim()) throw new Error("branch is required to recover. חסר שם ענף.");
          return { output: recoverText(await ops.recover(input.branch.trim())) };
        }
        const dryRun = input.action !== "clean";
        const text = cleanupText(await ops.cleanup(dryRun));
        const last = dryRun ? ops.last?.() : undefined;
        return { output: last ? `${text}\n${lastCleanupText(last)}` : text };
      },
    },
  ];
}
