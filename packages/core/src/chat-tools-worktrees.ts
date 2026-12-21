/**
 * The chat's `worktree_cleanup` tool (r-20261215-10): lists, and on the owner's yes removes, the task worktrees (and
 * their branches) that lose nothing: merged into main, empty, or exact duplicates (worktree-cleanup.ts). The
 * preview is read-only; the removal asks first. A folder a task still uses, uncommitted files and commits main does not
 * have are never touched (the same rules as the automatic cleanup).
 */
import { basename } from "node:path";
import type { AgentTool } from "@kesher/agent";
import type { CleanupResult } from "./worktree-cleanup.js";

/** What the tool needs from the task inbox. */
export interface WorktreeChatOps {
  /** Runs the cleanup (a dry run only lists). */
  cleanup(dryRun: boolean): Promise<CleanupResult>;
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
      askFirst: (input) => (input.action === "clean" ? "Remove the merged, empty and duplicate task worktrees and their branches. מחיקת עצי עבודה ממוזגים, ריקים וכפולים." : undefined),
      spec: {
        name: "worktree_cleanup",
        description: "Clean the task worktrees of this repo. action \"preview\" (default) lists what would go; \"clean\" removes only worktrees whose branch is already in main, that are empty (no commit of their own, clean folder) or exact duplicates of another run. Never touches uncommitted files, unmerged commits or a task that is running. ניקוי עצי עבודה של משימות.",
        inputSchema: { type: "object", properties: { action: { type: "string", enum: ["preview", "clean"] } }, additionalProperties: false },
      },
      async run(input) {
        if (input.action !== undefined && input.action !== "preview" && input.action !== "clean") throw new Error('action must be "preview" or "clean". הפעולה חייבת להיות preview או clean.');
        return { output: cleanupText(await ops.cleanup(input.action !== "clean")) };
      },
    },
  ];
}
