/**
 * Three read-only chat tools that open settings pages as chat surfaces (Roee 28.11: every page also works inside the
 * chat): `app_update_status` (the Updates page: installed version, the last rollback), `autonomy_status` (Tasks › Code:
 * the four PR counts, the auto-merge rule, the self-release) and `stale_move_status` (Settings › Task inbox: move tasks
 * that wait for Run too long). Each returns short English text for the model and `{ kind, data: { at } }`; the card
 * and panel (apps/web/src/AppUpdatesSurface.tsx, pages/AutonomySurface.tsx, settings/StaleMoveSurface.tsx) read the
 * live state and act through the pages' own API routes, without a model turn.
 */
import type { AgentTool } from "@kesher/agent";
import { EXECUTOR_NAMES, FAILOVER_DEFAULTS, staleBackup, staleMoveLine, staleRunHours, type AutonomyView, type InboxSettings } from "@kesher/shared";

/** Where the tools read from (each may be missing while that part of the server is off). */
export interface StatusSurfaceDeps {
  version: () => Promise<{ version: string; commit?: string }>;
  /** The update guard's view (update-guard.ts). */
  guard: () => { bad: string[]; lastRollback?: { from: string; to: string; at: number; reason: string; reinstalled: boolean } } | undefined;
  /** The autonomy loop's view (autonomy.ts); undefined while the loop is not built. */
  autonomy: () => Promise<AutonomyView> | undefined;
  /** The task inbox settings (config.taskInbox). */
  inbox: () => Partial<InboxSettings>;
  /** The clock (ms). */
  now?: () => number;
}

/** How long a rollback is still news (as the Updates page). */
const ROLLBACK_DAYS = 14;

/**
 * The Updates state as text.
 *
 * @param v - The installed version.
 * @param guard - The update guard's view.
 * @param now - The clock (ms).
 */
export function updatesText(v: { version: string; commit?: string }, guard: ReturnType<StatusSurfaceDeps["guard"]>, now: number): string {
  const lines = [`Installed: KesherAI v${v.version}${v.commit ? ` (${v.commit})` : ""}.`];
  const r = guard?.lastRollback;
  if (r && now - r.at < ROLLBACK_DAYS * 86_400_000) lines.push(`Last rollback: ${r.from} → ${r.to} (${new Date(r.at).toISOString()}): ${r.reason}.`);
  else lines.push(`No rollback in the last ${ROLLBACK_DAYS} days.`);
  if (guard?.bad.length) lines.push(`Skipped versions: ${guard.bad.join(", ")}.`);
  return lines.join("\n");
}

/**
 * The autonomy loop as text.
 *
 * @param v - The loop's view.
 */
export function autonomyText(v: AutonomyView): string {
  const ended = (s: string) => s === "merged" || s === "closed";
  const open = v.prs.filter((p) => !ended(p.stage)).length;
  const ci = v.prs.filter((p) => p.ci === "pending" && !ended(p.stage)).length;
  const merged = v.prs.filter((p) => p.stage === "merged").length;
  const waiting = v.prs.filter((p) => p.stage === "needs-roee").length;
  const s = v.settings;
  return [
    v.blocked ? `Blocked: ${v.blocked}.` : "",
    `PRs: ${open} open, ${ci} CI running, ${merged} merged, ${waiting} need Roee.`,
    s.autoMerge ? `Auto-merge: on for ≤${s.maxFiles} files and ≤${s.maxLines} lines with CI green and review ok.` : "Auto-merge: off.",
    `Self-release: ${s.release}${v.releaseHold ? ` (on hold: ${v.releaseHold})` : ""}; ${v.mergedSinceRelease} merged since the last release.`,
  ].filter(Boolean).join("\n");
}

/**
 * The "move tasks that wait for Run too long" setting as text.
 *
 * @param s - The task inbox settings.
 */
export function staleMoveText(s: Partial<InboxSettings>): string {
  const hours = staleRunHours(s.moveStaleHours);
  if (hours <= 0) return "Moving tasks that wait for Run too long is off.";
  const backup = staleBackup({ ...FAILOVER_DEFAULTS, ...s.failover }.code);
  if (!backup) return `Tasks waiting for Run over ${hours} h would move, but the code order has no agent that starts by itself.`;
  return `Tasks waiting for Run over ${hours} h move to ${EXECUTOR_NAMES[backup]}. History line: "${staleMoveLine(hours, backup)}".`;
}

/**
 * The tools.
 *
 * @param d - Where the state comes from.
 * @returns `app_update_status`, `autonomy_status` and `stale_move_status` (all read only).
 */
export function statusSurfaceTools(d: StatusSurfaceDeps): AgentTool[] {
  const now = () => (d.now ?? Date.now)();
  return [
    {
      risk: "read",
      spec: { name: "app_update_status", description: "Shows KesherAI's installed version, whether an update waits for a free moment, and the last rollback. The card has Install when free / Stop waiting.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: updatesText(await d.version(), d.guard(), at), surface: { kind: "app-updates", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "autonomy_status", description: "Shows the code autonomy loop: open PRs, CI running, merged, needing Roee, the auto-merge rule and the self-release state. The card has Merge / Close and the switches.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        const v = await d.autonomy()?.catch(() => undefined);
        return { output: v ? autonomyText(v) : "The autonomy loop is not running.", surface: { kind: "autonomy", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "stale_move_status", description: "Shows after how many hours a task waiting for Run moves to a backup agent, which agent, and the history line it writes. The card changes the hours.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: staleMoveText(d.inbox()), surface: { kind: "stale-move", data: { at } } };
      },
    },
  ];
}
