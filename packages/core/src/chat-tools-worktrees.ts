import { basename } from "node:path";
import type { AgentTool } from "@kesher/agent";
import type { SweptWorktree } from "./session-worktrees.js";

/** The task inbox's worktree cleanup (inbox-runner.ts), as the chat uses it. */
export interface WorktreeChatOps {
  status(): Promise<{ wouldRemove: SweptWorktree[]; last?: { at: number; removed: SweptWorktree[] }; running: boolean }>;
  run(): Promise<{ removed: SweptWorktree[]; busy: boolean }>;
}

/** At most this many folders are named in one answer; the rest are counted. */
const SHOWN = 30;

/** One folder as a short line: its folder name (never the full path), branch, and what goes. */
function line(w: SweptWorktree): string {
  const what = w.deps ? "packages only (node_modules); the work stays / רק החבילות" : w.orphan ? "leftover folder git forgot / תיקייה שנשארה" : "the whole worktree / כל התיקייה";
  return `- ${basename(w.path)}${w.branch ? ` (${w.branch})` : ""}: ${what}`;
}

/** A list of folders, capped at {@link SHOWN}. */
function lines(list: SweptWorktree[]): string[] {
  return [...list.slice(0, SHOWN).map(line), ...(list.length > SHOWN ? [`… and ${list.length - SHOWN} more / ועוד ${list.length - SHOWN}`] : [])];
}

/**
 * The worktree cleanup from the chat (work list 3-WT): show what it would remove now and its last run, or run it now.
 * The guards are the sweep's own (session-worktrees.ts `sweepWorktrees`): never a running or waiting task's folder,
 * never uncommitted work or a HEAD no remote branch holds (unless its task is closed); `show` is a dry run.
 *
 * @param ops - The inbox's sweep status and run.
 * @returns The chat tool `worktree_cleanup`.
 */
export function worktreeChatTools(ops: WorktreeChatOps): AgentTool[] {
  return [
    {
      risk: "write",
      askFirst: (input) =>
        input.action === "run"
          ? "Clean the task worktrees now (finished, pushed or closed ones; never a running task's folder or unpushed work). ניקוי תיקיות העבודה של המשימות עכשיו."
          : undefined,
      spec: {
        name: "worktree_cleanup",
        description:
          "The task inbox's worktree cleanup. show: what a cleanup would remove now (a dry run) and the last run; run: clean now. It never removes a running or waiting task's folder, uncommitted work or unpushed commits. ניקוי תיקיות העבודה (worktrees): הצגה או הרצה עכשיו.",
        inputSchema: {
          type: "object",
          properties: { action: { type: "string", enum: ["show", "run"] } },
          required: ["action"],
          additionalProperties: false,
        },
      },
      async run({ action }) {
        if (action === "show") {
          const s = await ops.status();
          const last = s.last
            ? [`Last run ${new Date(s.last.at).toISOString()}: ${s.last.removed.length} removed. ריצה אחרונה: ${s.last.removed.length} הוסרו.`, ...lines(s.last.removed)]
            : ["No run since KesherAI started. לא רץ מאז ההפעלה."];
          const now = s.running
            ? ["A cleanup is running now. ניקוי רץ עכשיו."]
            : s.wouldRemove.length
              ? [`Would remove now: ${s.wouldRemove.length}. יוסרו עכשיו: ${s.wouldRemove.length}.`, ...lines(s.wouldRemove)]
              : ["Nothing to remove now. אין מה לנקות עכשיו."];
          return { output: [...now, ...last].join("\n") };
        }
        if (action !== "run") throw new Error("Use show or run. בחרו show או run.");
        const r = await ops.run();
        if (r.busy) return { output: "A cleanup is already running. ניקוי כבר רץ." };
        if (!r.removed.length) return { output: "Nothing was removed. לא הוסר דבר." };
        return { output: [`Removed ${r.removed.length}. הוסרו: ${r.removed.length}.`, ...lines(r.removed)].join("\n") };
      },
    },
  ];
}
