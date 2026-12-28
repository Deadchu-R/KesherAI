/**
 * Four read-only chat tools that open settings pages as chat surfaces (Roee 28.11: every page also works inside the
 * chat): `app_update_status` (the Updates page: installed version, the last rollback), `autonomy_status` (Tasks › Code:
 * the four PR counts, the auto-merge rule, the self-release), `stale_move_status` (Settings › Task inbox: move tasks
 * that wait for Run too long) and `dispatcher_status` (the Tasks page's dispatcher: on/off, the order of the queue, its
 * chat). Each returns short English text for the model and `{ kind, data: { at } }`; the card and panel
 * (apps/web/src/AppUpdatesSurface.tsx, pages/AutonomySurface.tsx, settings/StaleMoveSurface.tsx,
 * pages/DispatcherSurface.tsx) read the live state and act through the pages' own API routes, without a model turn.
 */
import type { AgentTool } from "@kesher/agent";
import { agentBoardOf, filterBySensitivity, sensitivityCounts, sensitivityReasonText, byCategoryOrder, type SensitivityLike, type AgentBoard, type AgentTaskLike, type TaskReview } from "@kesher/shared";
import { JOB_KINDS, type DeviceProfile, type JobKind, type JobNeed, type JobTarget } from "./device-profile.js";
import { downtimeText, cleanFailoverOrder, cleanRunChoice, dispatchConfigOf, FAILOVER_DEFAULTS, limitSwitchLine, isScheduleUse, nextScheduleChange, normalizeSchedule, STALE_LEAD_NAME, staleChainOf, staleMoveLine, staleRunHours, staleStepName, type AutonomyView, type InboxSettings, type LimitStatusRow, type RunChoice, type ScheduleUse } from "@kesher/shared";

/** Where the tools read from (each may be missing while that part of the server is off). */
export interface StatusSurfaceDeps {
  version: () => Promise<{ version: string; commit?: string }>;
  /** The update guard's view (update-guard.ts). */
  guard: () => { bad: string[]; lastRollback?: { from: string; to: string; at: number; reason: string; reinstalled: boolean } } | undefined;
  /** The autonomy loop's view (autonomy.ts); undefined while the loop is not built. */
  autonomy: () => Promise<AutonomyView> | undefined;
  /** The inbox's tasks, for `agent_board_status` (undefined while the inbox is not built). */
  tasks?: () => Promise<readonly AgentTaskLike[]>;
  /** One task's review (task-review.ts), for `task_review_status` (undefined while the inbox is not built). */
  review?: (taskId: string) => Promise<TaskReview>;
  /** The task inbox settings (config.taskInbox). */
  inbox: () => Partial<InboxSettings>;
  /** The providers inside a remembered usage limit (limit-fallback.ts `limitRows`), for `limit_fallback_status`. */
  limits?: () => readonly LimitStatusRow[];
  /** The phone and watch quiet hours (config.notifications.quietHours; either stored shape). */
  quietHours?: () => unknown;
  /** The model unload hours (config.guard.unloadHours; either stored shape). */
  unloadHours?: () => unknown;
  /** The user's own tailnet name (config.privacy.ownTailnet; empty or undefined: none). */
  ownTailnet?: () => string | undefined;
  /** Where a job runs (Devices.target, CH-15); undefined while My devices is not built. */
  deviceTarget?: (job: JobNeed, runOn?: RunChoice) => Promise<JobTarget & { here: DeviceProfile; me: string }>;
  /** The PC's recent downtime records, newest first (pc-alive.ts), for `computer_help_status`. */
  downtime?: () => readonly import("@kesher/shared").DowntimeRecord[];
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
  const stale = v.prs.filter((p) => p.stale).length;
  const noReview = v.prs.filter((p) => p.stage === "needs-roee" && p.why.length === 1 && p.why[0] === "no review").length;
  const s = v.settings;
  return [
    v.blocked ? `Blocked: ${v.blocked}.` : "",
    `PRs: ${open} open, ${ci} CI running, ${merged} merged, ${waiting} waiting for you.`,
    noReview ? `${noReview} wait only for a reviewer's pass (asked again in the autonomous hours, up to 3 tries).` : "",
    stale ? `${stale} stale (open over 14 days, CI failed): "Close all stale" on the card closes them.` : "",
    s.autoMerge ? `Auto-merge: on for ≤${s.maxFiles} files and ≤${s.maxLines} lines with CI green and review ok.` : "Auto-merge: off.",
    v.policy ? (v.policy.error ? `${v.policy.file} could not be read (${v.policy.error}): auto-merge stopped until it is fixed.` : `Repository policy ${v.policy.file}: ≤${v.policy.maxFiles} files, ≤${v.policy.maxLines} lines${v.policy.allowedPaths.length ? `, only in ${v.policy.allowedPaths.slice(0, 4).join(", ")}` : ""}${v.policy.forbiddenPaths.length ? `, not in ${v.policy.forbiddenPaths.slice(0, 4).join(", ")}` : ""} (the stricter limit wins).`) : "",
    `Self-release: ${s.release}${v.releaseHold ? ` (on hold: ${v.releaseHold})` : ""}; ${v.mergedSinceRelease} merged since the last release.${v.plan ? ` Plan: ${v.plan.from} → ${v.plan.version} (${v.plan.prs.length} PRs; "Plan now" on the card makes it again).` : ""}`,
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
  const chain = staleChainOf(s.staleChain, { ...FAILOVER_DEFAULTS, ...s.failover }.code);
  return `Tasks waiting for Run over ${hours} h go, in order, to: ${chain.map(staleStepName).join(" → ")}. Private and security tasks go only to ${STALE_LEAD_NAME}. History line: "${staleMoveLine(hours, chain[0]!)}".`;
}

/**
 * The automatic fallback on a usage limit as text: the switch, the order for code tasks, and each provider that is
 * waiting for its reset.
 *
 * @param s - The task inbox settings.
 * @param rows - The remembered limits (soonest reset first).
 */
export function limitFallbackText(s: Partial<InboxSettings>, rows: readonly LimitStatusRow[]): string {
  const f = { ...FAILOVER_DEFAULTS, ...s.failover };
  if (!f.enabled) return "Switching to the next provider when a limit is hit is off: a task waits for its provider's reset.";
  const waits = rows.length ? rows.map((r) => `${r.name} (${r.kind} limit, not before ${new Date(r.until).toISOString().slice(0, 16)}Z${r.estimated ? ", estimated" : ""})`).join("; ") : "none";
  return `When a provider hits its limit, its task goes to the next of your own providers that may take it, in order: ${cleanFailoverOrder("code", f.code).join(" → ")}. Private and security tasks keep their restrictions; no account is rotated. Waiting for a reset: ${waits}. Example line: "${limitSwitchLine("GhostCLI", "OpenCode Go")}".`;
}

/** What each use of the shared schedule says in the model's text. */
const SCHEDULE_WORDS: Record<ScheduleUse, { name: string; off: string; on: string; note: string }> = {
  autonomous: { name: "Autonomous work hours", off: "models on this computer may start by themselves at any hour.", on: "models on this computer may work", note: "The hours are for models that run on this computer: cloud executors, the work feeder and the research loop start at any hour. PRs, merges and self-release follow the hours too. Tasks started by hand are always allowed." },
  updates: { name: "Update hours", off: "a waiting update installs by itself at any free moment.", on: "automatic install is allowed", note: "\"Stop everything and update now\" works at any hour, and a running game never changes this." },
  quiet: { name: "Quiet hours", off: "the phone and watch get every notification you enabled.", on: "the phone and watch are quiet (approvals still reach them)", note: "Notifications stay in the list on this computer." },
  unload: { name: "Unload hours", off: "idle models unload after their usual idle time.", on: "idle models unload after one minute without use (this never loads a model)", note: "Models stay closed until something needs them; the setting only shortens the idle time." },
};

/**
 * One use of the weekly schedule as text for the model: on or off, each row, and the next change.
 *
 * @param stored - The stored schedule (either shape; undefined = off).
 * @param nowMs - The clock (ms).
 * @param use - Which schedule (the words differ).
 */
export function scheduleTextOf(stored: unknown, nowMs: number, use: ScheduleUse): string {
  const w = SCHEDULE_WORDS[use];
  const c = normalizeSchedule(stored);
  if (!c?.enabled) return `${w.name} are off: ${w.off}`;
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const rows = c.rows.map((r) => `${r.enabled ? "" : "(off) "}${r.days.map((d) => days[d]).join(",") || "no days"} ${r.from}-${r.to}${r.from === r.to ? " (all day)" : ""}`);
  const now = new Date(nowMs);
  const n = nextScheduleChange(c, now);
  const hhmm = n ? `${String(n.at.getHours()).padStart(2, "0")}:${String(n.at.getMinutes()).padStart(2, "0")}` : "";
  const when = !n ? (c.rows.some((r) => r.enabled) ? "Active always." : "Never active.")
    : n.active ? `Not active now; starts ${n.daysAhead === 0 ? "today" : n.daysAhead === 1 ? "tomorrow" : days[n.at.getDay()]} at ${hhmm}.`
    : `Active now until ${n.daysAhead === 0 ? "" : n.daysAhead === 1 ? "tomorrow " : `${days[n.at.getDay()]} `}${hhmm}.`;
  return `${w.name} are on, by the PC's clock; while active, ${w.on}. Rows: ${rows.join("; ") || "none"}. ${when} ${w.note}`;
}

/**
 * The autonomous work hours (the weekly schedule) as text for the model.
 *
 * @param s - The task inbox settings (the schedule may still be in the old one-window shape).
 * @param nowMs - The clock (ms).
 */
export function scheduleText(s: Partial<InboxSettings>, nowMs: number): string {
  return scheduleTextOf(s.autonomousHours, nowMs, "autonomous");
}

/**
 * The task dispatcher's settings as text (WORK_LIST category 5): on/off, how much it tries agents with few runs, the
 * small model on the processor, and whether it waits while a game runs.
 *
 * @param s - The task inbox settings.
 */
export function dispatcherText(s: Partial<InboxSettings>): string {
  const c = dispatchConfigOf(s.dispatch);
  if (!c.on) return "The task dispatcher is off: the queue keeps the order tasks came in, and \"auto\" tasks follow the routing table.";
  return [
    "The task dispatcher is on: queue order = urgency × chance of success × quota left; \"auto\" tasks go to the scorer's top pick.",
    `Exploration: ${Math.round(c.exploration * 100)}%.`,
    c.model ? `Small model on the processor: ${c.model} (${c.threads} threads) for classifying, ties and the one-line reason.` : "No small model: the plain scorer decides and writes the reason.",
    s.notWhileGame === false ? "It keeps going while a game runs." : "It pauses while a game runs.",
  ].join("\n");
}

/**
 * The agent board as text for the model (agent-board.ts): the counts, what waits for the person, and the collisions.
 *
 * @param b - The board.
 */
export function agentBoardText(b: AgentBoard): string {
  const c = b.counts;
  const lines = [`Agents: ${c.working} working, ${c["needs-you"]} waiting for you, ${c.queued} queued, ${c.failed} failed, ${c.done} done.`];
  for (const r of b.rows.filter((x) => x.state === "needs-you")) lines.push(`- ${r.id} ${r.title}: waits for you (${r.reasonText?.en ?? r.reason})`);
  for (const o of b.overlaps) lines.push(`- ${o.a} and ${o.b} may change the same files: ${o.where.join("; ")}`);
  return lines.join("\n");
}

/**
 * A task's review as text for the model: the branch, the files with their counts, and the owner's answer. No diff
 * text (the card shows it), so the model's context stays small.
 *
 * @param r - The review.
 */
export function reviewText(r: TaskReview): string {
  const lines = [`Review of ${r.id} (${r.branch} against ${r.base}): ${r.totalFiles} files, +${r.added} -${r.removed}${r.truncated ? ", the diff is cut" : ""}.`];
  for (const f of r.files.slice(0, 30)) lines.push(`- ${f.path}: ${f.binary ? "binary" : `+${f.added} -${f.removed}`} (${f.status})`);
  if (r.files.length > 30) lines.push(`- and ${r.files.length - 30} more`);
  lines.push(r.decision ? `The owner answered: ${r.decision.decision}.` : `Answers open: ${Object.entries(r.actions).filter(([, on]) => on).map(([k]) => k).join(", ") || "none"}. Only the owner answers, on the card or the Tasks page.`);
  return lines.join("\n");
}

/**
 * The tools.
 *
 * @param d - Where the state comes from.
 * @returns `my_screen`, `app_update_status`, `autonomy_status`, `stale_move_status`, `limit_fallback_status`, `dispatcher_status`, `agent_board_status`, `logs_status`, `own_network_status`, `processor_status`, `device_target_status` and `schedule_status` (all read only).
 */
export function statusSurfaceTools(d: StatusSurfaceDeps): AgentTool[] {
  const now = () => (d.now ?? Date.now)();
  return [
    {
      risk: "read",
      spec: { name: "my_screen", description: "Opens the user's own screen in the chat: what waits for them (approvals, questions, reviews), answered right there, and today's schedule. Read only.", inputSchema: { type: "object", properties: {} } },
      async run() {
        return { output: "The card with what waits for the user is open; they answer in it.", surface: { kind: "my-screen", data: { at: now() } } };
      },
    },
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
      spec: { name: "stale_move_status", description: "Shows after how many hours a task waiting for Run moves on, the backup chain (GhostCLI → another available agent → Claude by default), and the history line it writes. The card changes the hours and the chain order.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: staleMoveText(d.inbox()), surface: { kind: "stale-move", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "limit_fallback_status", description: "Shows what happens when a provider hits its usage limit: the switch, the order tasks move in, and each provider waiting for its reset (never retried early). The card has the switch and the order.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: limitFallbackText(d.inbox(), d.limits?.() ?? []), surface: { kind: "limit-fallback", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "dispatcher_status", description: "Shows the task dispatcher: on or off, the waiting tasks in its order with the reason for each, and its settings. The card has the on/off switch and the chat with the dispatcher.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: dispatcherText(d.inbox()), surface: { kind: "dispatcher", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "agent_board_status", description: "Shows all agent tasks in one place: one status each (working, waiting for you, done, failed, queued), which ones wait for the person and why, and a warning when two active tasks may change the same files. The card opens a task; nothing is changed from it.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        const tasks = (await d.tasks?.().catch(() => undefined)) ?? [];
        return { output: agentBoardText(agentBoardOf(tasks, at)), surface: { kind: "agent-board", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "task_sensitivity_status", description: "Shows which inbox tasks are sensitive (security words, high risk, a security path or private data) and which are clean, in the order of the work list's categories. Sensitive tasks go only to Claude or the local model; clean ones may go to the external pool. The card filters all / sensitive / clean and can check the labels again; nothing is moved from it.", inputSchema: { type: "object", properties: { filter: { type: "string", enum: ["all", "sensitive", "clean"], description: "Which tasks to list (default sensitive)." } } } },
      async run(input) {
        const raw = (input as { filter?: unknown } | undefined)?.filter;
        const filter = raw === "all" || raw === "clean" ? raw : "sensitive";
        const tasks = ((await d.tasks?.().catch(() => undefined)) ?? []) as readonly (SensitivityLike & { id?: string; title?: string; status?: string })[];
        const n = sensitivityCounts(tasks);
        const rows = byCategoryOrder(filterBySensitivity(tasks, filter)).filter((t) => !["done", "failed", "declined", "skipped", "partial"].includes(t.status ?? "")).slice(0, 15);
        const lines = rows.map((t) => `${t.id ?? "?"} [${t.category ?? "-"}] ${String(t.title ?? "").slice(0, 80)}${sensitivityReasonText(t) ? ` (${sensitivityReasonText(t)})` : ""}`);
        return { output: `Tasks: ${n.sensitive} sensitive, ${n.clean} clean. Open ${filter === "all" ? "" : `${filter} `}tasks by category:\n${lines.join("\n") || "none"}`, surface: { kind: "task-sensitivity", data: { at: now() } } };
      },
    },
    {
      risk: "read",
      spec: { name: "task_review_status", description: "Shows what an agent task changed (its branch against its base): the files and a diff per file, on a card with Approve / Reject / Ask for changes. Read only for you: only the owner answers.", inputSchema: { type: "object", properties: { task_id: { type: "string", description: "The task id, e.g. c-20261209-01." } }, required: ["task_id"] } },
      async run(input) {
        const id = (input as { task_id?: unknown } | undefined)?.task_id;
        if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) return { output: "Give the task id (for example c-20261209-01).", isError: true };
        if (!d.review) return { output: "The task inbox is not running.", isError: true };
        const r = await d.review(id).catch((e: Error) => e);
        if (r instanceof Error) return { output: `No review for ${id}: ${r.message.slice(0, 120)}`, isError: true };
        return { output: reviewText(r), surface: { kind: "task-review", data: { at: now(), taskId: id } } };
      },
    },
    {
      risk: "read",
      spec: { name: "logs_status", description: "Shows the Logs page: the ignored log patterns that are surging again and the most frequent patterns of a log. The card has Keep ignoring, Stop ignoring and Show lines.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: "The logs card is open: ignored-but-surging patterns first, then the top patterns of the log.", surface: { kind: "logs", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "own_network_status", description: "Shows the user's own Tailscale network (tailnet) name: only *.ts.net machines in it count as their own network (a model there is a server, not the cloud). The card changes the name.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        const t = d.ownTailnet?.() ?? "";
        return { output: t ? `My Tailscale network: ${t}. Machines in it count as the user's own network; other *.ts.net addresses are the cloud.` : "No Tailscale network set: every *.ts.net address counts as the cloud.", surface: { kind: "own-network", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "processor_status", description: "Shows the models in memory: every llama-server running with its real memory, who loaded it, why and since when, a warning for one that is not KesherAI's, the 'Keep models loaded' switch (off by default) and each model's minutes until unload. The card changes them and stops a process that is not KesherAI's.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: "The models-in-memory card is open: each llama-server with its memory and who loaded it; models load when a job needs them and unload after their idle minutes unless 'Keep models loaded' is on.", surface: { kind: "processor", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: {
        name: "device_target_status",
        description: "Shows which of the user's computers runs heavy work (pictures, video, music, 3D, chat models over 8B): this one, or the strong PC when this one is a laptop on battery or short of graphics memory, with each computer's memory, graphics memory and power. The card has Check again.",
        inputSchema: { type: "object", properties: { kind: { type: "string", enum: [...JOB_KINDS], description: "The kind of job to route (default image)." } } },
      },
      async run(input, ctx) {
        const at = now();
        const raw = (input as { kind?: unknown } | undefined)?.kind;
        const kind: JobKind = JOB_KINDS.includes(raw as JobKind) ? (raw as JobKind) : "image";
        // This chat's own choice (the card changes it, no model turn): read here, never set by the model.
        const runOn = cleanRunChoice(ctx.runOn);
        const t = await d.deviceTarget?.({ kind }, runOn).catch(() => undefined);
        return { output: t ? deviceTargetText(kind, t, runOn) : "My devices is not running here.", surface: { kind: "device-target", data: { at, job: kind } } };
      },
    },
    {
      risk: "read",
      spec: { name: "schedule_status", description: "Shows one of the weekly schedules (rows of days and hours, on/off per row): `which` = autonomous (default: when models on this computer may run by themselves), updates (when a waiting update may install by itself) quiet (when the phone and watch are quiet) or unload (when idle models are unloaded after a minute). Says whether it is active now and when it changes. The card edits the rows, the presets and the switch, without a model turn.", inputSchema: { type: "object", properties: { which: { type: "string", enum: ["autonomous", "updates", "quiet"], description: "Which schedule (default autonomous)." } } } },
      async run(input) {
        const at = now();
        const raw = (input as { which?: unknown } | undefined)?.which;
        const which: ScheduleUse = isScheduleUse(raw) ? raw : "autonomous";
        const inbox = d.inbox();
        const stored = which === "autonomous" ? inbox.autonomousHours : which === "updates" ? inbox.updateHours : which === "quiet" ? d.quietHours?.() : d.unloadHours?.();
        return { output: scheduleTextOf(stored, at, which), surface: { kind: "schedule", data: which === "autonomous" ? { at } : { at, which } } };
      },
    },
    {
      risk: "read",
      spec: { name: "computer_help_status", description: "Shows whether this PC was down lately (for example after a Windows update restart that waited at the sign-in screen) and the owner's own options so Windows finishes an update and signs in by itself (the setting 'Use my sign-in info to automatically finish setting up my device after an update', or an auto sign-in as the owner's own choice). KesherAI never stores or types a Windows password and never changes those settings; the card only explains the steps.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: computerHelpText(d.downtime?.() ?? [], at), surface: { kind: "computer-help", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: { name: "question_box", description: "Opens the question box: one box where the owner asks what runs, what finished, what is stuck, the quotas or a task id and gets the answer from the task inbox data with no model; other questions go to the cheapest model that is already available, and a code change or decision becomes an inbox task. Shows which route answered and why. Read only.", inputSchema: { type: "object", properties: {} } },
      async run() {
        const at = now();
        return { output: "The question box is open. Ask it about the task inbox: status questions are answered from the inbox data without a model.", surface: { kind: "question-box", data: { at } } };
      },
    },
  ];
}

/**
 * The Computer help state as text for the model: the newest downtime (one plain line) and the owner's options.
 *
 * @param recent - The downtime records, newest first.
 * @param now - The clock (ms).
 */
export function computerHelpText(recent: readonly import("@kesher/shared").DowntimeRecord[], now: number): string {
  const last = recent[0];
  const head = last ? downtimeText(last, now, false) : "No downtime recorded lately.";
  const fix = last?.kind === "signin-wait" ? " The owner can let Windows finish updates and sign in by itself: Windows Settings > Accounts > Sign-in options > 'Use my sign-in info to automatically finish setting up my device after an update' (on), or an auto sign-in as their own choice (less safe). KesherAI never stores or types a Windows password and never changes these settings." : "";
  return head + fix;
}

/**
 * The device router's pick as text for the model.
 *
 * @param kind - The job kind asked about.
 * @param t - The pick, with this computer's profile and name.
 * @param runOn - This chat's computer choice (undefined = auto).
 */
export function deviceTargetText(kind: JobKind, t: JobTarget & { here: DeviceProfile; me: string }, runOn?: RunChoice): string {
  const gb = (mb?: number) => (mb ? `${(mb / 1024).toFixed(mb < 10240 ? 1 : 0)} GB` : "none");
  const why = t.reason === "battery" ? "this computer is on battery" : t.reason === "game" ? "a game is running on this computer" : t.reason === "pinned" ? "this chat is set to run heavy work there" : t.reason === "low-vram" ? "this computer has too little graphics memory" : "";
  const where = t.target === "here" ? `runs here on ${t.me}` : t.target === "peer" ? `goes to ${t.name ?? "the other computer"} because ${why}` : `has no computer that can run it now because ${why}; no strong computer is online`;
  const power = t.here.power === "battery" ? "on battery" : t.here.power === "ac" ? "on the wall" : "power unknown";
  const choice = runOn ? ` This chat is set to ${runOn === "here" ? "this computer" : "another computer"}${t.refused ? ` but that was refused (${t.refused}), so the automatic pick applies` : ""}.` : " This chat is on auto.";
  return `A ${t.heavy ? "heavy" : "light"} ${kind} job ${where}.${choice} ${t.me}: RAM ${gb(t.here.ramMb)}, graphics memory ${gb(t.here.vramMb)}, ${t.here.battery ? "laptop" : "desktop"}, ${power}.`;
}
