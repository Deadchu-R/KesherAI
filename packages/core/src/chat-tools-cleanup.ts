/**
 * Chat tools for two pages that had no chat path yet (r-20261215-10; standing rule "tools in the chat"):
 * - 3-WT the worktree cleanup: `worktree_cleanup` shows what the sweep would remove now and its last run, and with
 *   `run: true` runs it now (after the approval card). The same guards as the timer's sweep: never the folder of a task
 *   that runs, waits or needs approval, a pool slot in use, uncommitted work or a HEAD no remote holds.
 * - 3-RS "Continue what was running": `resume_list` lists the card's items, `resume_act` continues or drops one (after
 *   the approval card). A chat's continue counts as a remote press: an Antigravity task still asks on the PC.
 */
import type { AgentTool } from "@kesher/agent";
import type { ResumeItem } from "./resume-board.js";
import type { SweptWorktree } from "./session-worktrees.js";

/** The worktree sweep's view (inbox-runner.ts `worktreeSweepView`). */
export interface SweepView {
  preview: SweptWorktree[];
  last?: { at: number; removed: SweptWorktree[] };
  nextAt?: number;
  running: boolean;
}

/** What the tools need. */
export interface CleanupToolDeps {
  /** The sweep's view now (nothing is removed). */
  sweepView: () => Promise<SweepView>;
  /** Runs the sweep now; the folders removed. */
  sweepNow: () => Promise<string[]>;
  /** The "Continue what was running" card (absent: no card in this KesherAI). */
  resume?: {
    list: () => Promise<{ reason?: string; at?: string; items: ResumeItem[] }>;
    act: (id: string, action: "continue" | "drop") => Promise<boolean>;
  };
}

/** The last part of a path (the folder's name), for short lines. */
const nameOf = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * One swept folder as a line: what goes (the folder, or only its packages) and why.
 *
 * @param w - The folder.
 */
export function sweptLine(w: SweptWorktree): string {
  if (w.deps) return `${nameOf(w.path)}: only its packages (node_modules); the work stays`;
  if (w.orphan) return `${nameOf(w.path)}: a leftover folder git no longer knows`;
  return `${nameOf(w.path)}${w.branch ? ` (${w.branch})` : ""}: finished (closed, or pushed and clean)`;
}

/**
 * The sweep's view as text for the model.
 *
 * @param v - The view.
 * @param now - The clock (ms).
 */
export function sweepText(v: SweepView, now: number): string {
  const ago = (ms: number) => `${Math.max(0, Math.round((now - ms) / 60_000))} min ago`;
  const lines = [
    v.running ? "A sweep is running now." : v.preview.length ? `A sweep now would remove ${v.preview.length}:` : "A sweep now would remove nothing.",
    ...v.preview.slice(0, 20).map((w) => `- ${sweptLine(w)}`),
    ...(v.preview.length > 20 ? [`- … and ${v.preview.length - 20} more`] : []),
    v.last ? `Last sweep ${ago(v.last.at)}: removed ${v.last.removed.length}.` : "No sweep since KesherAI started.",
    ...(v.nextAt ? [`The next one runs by itself ${v.nextAt > now ? `in ${Math.round((v.nextAt - now) / 60_000)} min` : "at the next loop"}.`] : []),
    "Never removed: a folder of a task that runs, waits or needs approval, uncommitted work, or a commit no remote branch holds.",
  ];
  return lines.join("\n");
}

/**
 * The card's items as text for the model.
 *
 * @param r - The card.
 */
export function resumeText(r: { reason?: string; items: ResumeItem[] }): string {
  if (!r.items.length) return "Nothing is waiting on the \"Continue what was running\" card.";
  return [
    `"Continue what was running"${r.reason ? ` (after a ${r.reason})` : ""}: ${r.items.length} item${r.items.length === 1 ? "" : "s"}.`,
    ...r.items.slice(0, 30).map((i) => `- ${i.id} · ${i.kind} · ${i.title}${i.detail ? ` (${i.detail})` : ""}${i.auto ? " · goes on by itself (Drop only)" : ""}`),
  ].join("\n");
}

/**
 * The chat tools.
 *
 * @param d - The sweep and the card.
 * @param now - The clock (ms).
 */
export function cleanupTools(d: CleanupToolDeps, now: () => number = Date.now): AgentTool[] {
  const tools: AgentTool[] = [
    {
      risk: "read",
      spec: {
        name: "worktree_cleanup",
        description: "The task inbox's worktree cleanup: what it would remove now (finished task folders, leftovers, packages of idle folders) and its last run. Read only; to run it now use worktree_cleanup_run.",
        inputSchema: { type: "object", properties: {} },
      },
      run: async () => ({ output: sweepText(await d.sweepView(), now()) }),
    },
    {
      risk: "write",
      askFirst: () => "Run the worktree cleanup now (finished task folders and idle packages; never a running or unpushed one). ניקוי תיקיות העבודה עכשיו.",
      spec: {
        name: "worktree_cleanup_run",
        description: "Runs the task inbox's worktree cleanup now (the same guards as the automatic one). Use when the user asks to free space or clean worktrees.",
        inputSchema: { type: "object", properties: {} },
      },
      run: async () => {
        const gone = await d.sweepNow();
        return { output: gone.length ? `Removed ${gone.length}: ${gone.slice(0, 20).map(nameOf).join(", ")}${gone.length > 20 ? " …" : ""}.` : "Nothing to remove now (or a sweep was already running)." };
      },
    },
  ];
  const resume = d.resume;
  if (!resume) return tools;
  return [
    ...tools,
    {
      risk: "read",
      spec: {
        name: "resume_list",
        description: "Lists the \"Continue what was running\" card: what the last close (an update, a restart) or a stuck-stop cut off, with ids for resume_act.",
        inputSchema: { type: "object", properties: {} },
      },
      run: async () => ({ output: resumeText(await resume.list()) }),
    },
    {
      risk: "write",
      askFirst: (input) => `${input.action === "drop" ? "Drop" : "Continue"} "${String(input.id)}" from the "Continue what was running" card. ${input.action === "drop" ? "הסרה" : "המשך"} מהכרטיס.`,
      spec: {
        name: "resume_act",
        description: "Continues or drops one item of the \"Continue what was running\" card (ids from resume_list). An Antigravity task still asks on the PC.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string", maxLength: 200 }, action: { type: "string", enum: ["continue", "drop"] } },
          required: ["id", "action"],
        },
      },
      run: async (input) => {
        const id = typeof input.id === "string" ? input.id.trim() : "";
        const action = input.action === "drop" ? "drop" : input.action === "continue" ? "continue" : undefined;
        if (!id || !action) throw new Error("Give an id from resume_list and continue or drop.");
        const ok = await resume.act(id, action);
        return { output: ok ? `${action === "drop" ? "Dropped" : "Continued"} ${id}.` : `${id} is no longer waiting on the card.` };
      },
    },
  ];
}
