/**
 * The plain-text answers of the Claude connector's tools (what the model reads; the views draw the same data).
 * Shared by the hub's MCP server (apps/hub/src/mcp.ts) and KesherAI's own MCP server (the Claude Desktop extension),
 * so Claude sees the same words from both. Plain data in, a string out; no Node or browser API.
 */
import type { ConnectorAgent, ConnectorApproval, ConnectorJob, ConnectorTaskRow, ConnectorUpdate } from "./hub-connector.js";
import type { ConnectorAnswer } from "./hub-connector.js";
import { CONNECTOR_ACTIONS } from "./hub-connector.js";
import type { ProviderQuota } from "./provider-quotas.js";
import { minutesText } from "./time-estimates.js";

/**
 * The task list: one line per task.
 *
 * @param tasks - The rows.
 * @returns The lines, or "No tasks match."
 */
export function tasksText(tasks: readonly ConnectorTaskRow[]): string {
  return tasks.length ? tasks.map((t) => `${t.taskId} [${t.state}] ${t.title}${t.attention === "needs-you" ? ` ⚠ waits for you${t.attentionReason ? ` (${t.attentionReason})` : ""}` : ""}${t.overlaps?.length ? ` ⚠ may collide with ${t.overlaps.join(", ")}` : ""} (${t.kind ? `${t.kind}, ` : ""}${t.executor}${t.queuePos ? `, #${t.queuePos} in line` : ""}${t.steps ? `, step ${t.steps}${t.estSteps ? ` of ~${t.estSteps}` : ""}` : ""}${t.estMinutes ? `, ${minutesText(t.estMinutes)}${t.etaAt ? ` (ready ${new Date(t.etaAt).toISOString().slice(11, 16)} UTC)` : ""}` : ""})`).join("\n") : "No tasks match.";
}

/**
 * One task: a line of facts, the result, and the newest steps.
 *
 * @param a - An answer that holds a task.
 * @returns The text.
 */
export function taskText(a: ConnectorAnswer): string {
  const t = a.task!;
  const head = `${t.taskId} [${t.state}] ${t.title} (${[t.kind, t.executor, t.model, t.branch, t.steps ? `step ${t.steps}${t.estSteps ? ` of ~${t.estSteps}` : ""}` : "", t.estMinutes ? minutesText(t.estMinutes) : ""].filter(Boolean).join(", ")})`;
  const extra = [t.tokens ? `${t.tokens} tok` : "", t.lineReason ? `Line: ${t.lineReason}` : ""].filter(Boolean).join(" · ");
  const steps = t.stepLog.map((s) => `- ${s.tool}${s.target ? ` ${s.target}` : ""}${s.error ? ` (failed${s.reason ? `: ${s.reason}` : ""})` : ""}`);
  const r = t.review;
  const review = r ? [`Changes: ${r.totalFiles} files, +${r.added} -${r.removed}${r.decision ? `; owner answered: ${r.decision}` : "; only the owner can approve, reject or ask for changes"}`, ...r.files.slice(0, 30).map((f) => `- ${f.path} ${f.binary ? "(binary)" : `+${f.added} -${f.removed}`}`), r.diff ? `Diff (cut):\n${r.diff}` : ""].filter(Boolean).join("\n") : "";
  return [head, extra, t.result || t.cause ? `Result: ${t.result ?? t.cause}` : "", steps.length ? `Latest steps:\n${steps.join("\n")}` : "", review].filter(Boolean).join("\n");
}

/**
 * What is left of each provider.
 *
 * @param quotas - The PC's quotas.
 * @returns One line per provider.
 */
export function quotasText(quotas: readonly ProviderQuota[]): string {
  return quotas.map((q) => `${q.name}: ${q.state}${q.tokensToday ? ` · ${q.tokensToday} tokens today` : ""}${q.cacheReadToday ? ` (+${q.cacheReadToday} cache reads)` : ""}${weekText(q)}${q.state === "out" && q.until ? ` · not before ${new Date(q.until).toISOString().slice(0, 16)}Z` : ""}${q.bars.map((b) => ` · ${b.label} ${typeof b.left === "number" ? `${Math.round(b.left * 100)}% left` : typeof b.used === "number" ? `${b.used}${b.limit ? `/${b.limit}` : ""} used` : "?"}${b.resetAt ? ` (back ${new Date(b.resetAt).toISOString().slice(0, 16)}Z)` : ""}${b.outAt && (!b.resetAt || b.outAt < b.resetAt) ? ` (at this pace empty ${new Date(b.outAt).toISOString().slice(0, 16)}Z)` : ""}`).join("")}${todayTasksText(q)}${batchText(q)}`).join("\n") || "No quotas reported.";
}

/**
 * The Batch API row's cost line (r-20261205-236): tokens through batches and the estimated saving against the normal price.
 *
 * @param q - One row of the quotas list.
 * @returns " · batch: … tokens, saved about $… (about 50% off the normal price)", or "" when the row has no batch counters.
 */
export function batchText(q: Pick<ProviderQuota, "batchTokens" | "batchSavedUsd">): string {
  if (q.batchTokens === undefined && q.batchSavedUsd === undefined) return "";
  return ` · batch: ${q.batchTokens ?? 0} tokens, saved about $${(q.batchSavedUsd ?? 0).toFixed(2)} (about 50% off the normal price)`;
}

/**
 * The Claude row's 7 days over every Claude Code user on this PC (r-20261220-72).
 *
 * @param q - One row of the quotas list.
 * @returns " · 7 days on this PC: …", or "" when the row has no week.
 */
export function weekText(q: Pick<ProviderQuota, "week" | "sources">): string {
  if (!q.week) return "";
  const top = (q.sources ?? []).map((s) => `${s.label} (${s.kind}) ${Math.round(s.share * 100)}%`).join(", ");
  return ` · 7 days on this PC: ${q.week.tokens} tokens + ${q.week.cacheRead} cache reads${top ? `; by source: ${top}` : ""}`;
}

/**
 * GhostCLI's day by task for the quotas text (Roee, 14.12): tasks done, its success with only failures on its side,
 * and what KesherAI stopped (not counted against it).
 *
 * @param q - One row of the quotas list.
 * @returns " · today: …", or "" when the row has no day by task.
 */
export function todayTasksText(q: Pick<ProviderQuota, "todayByTask" | "today">): string {
  const b = q.todayByTask;
  if (!b?.tasks) return "";
  const theirs = b.failed + b.server + b.limited;
  return ` · today: ${b.done} of ${b.tasks} tasks done (${Math.round((100 * b.done) / b.tasks)}% of all)${b.successPct !== undefined ? `, ${b.successPct}% on its side` : ""} (${theirs} failed on its side: ${b.server} server, ${b.failed} model, ${b.limited} limits; ${b.stopped} stopped by KesherAI, not counted${q.today ? `; ${q.today.runs} attempts` : ""})`;
}

/**
 * The agents and the task each works on.
 *
 * @param agents - The PC's agents.
 * @returns One line per agent.
 */
export function agentsText(agents: readonly ConnectorAgent[]): string {
  return agents.map((g) => `${g.kind} ${g.state}${g.label ? ` (${g.label})` : ""}${g.task ? ` → ${g.task.taskId} ${g.task.title}${g.task.now ? ` · last step: ${g.task.now.tool}${g.task.now.target ? ` ${g.task.now.target}` : ""}` : ""}` : ""}`).join("\n") || "No agents reported.";
}

/**
 * The approval cards waiting, with what each would do.
 *
 * @param items - The waiting cards.
 * @param canAnswer - Whether the PC lets the connector answer them.
 * @returns The text.
 */
export function approvalsText(items: readonly ConnectorApproval[], canAnswer: boolean | undefined): string {
  if (!items.length) return "Nothing waits for approval.";
  const lines = items.map((a) => `${a.requestId} (chat ${a.conversationId}) ${a.tool}${a.who ? ` by ${a.who}` : ""} · ${a.reason}${a.locked ? " [only the user may allow this, in KesherAI]" : a.editField ? ` [can be edited: ${a.editField}]` : ""}\n${a.preview}`);
  return [...lines, canAnswer === false ? "The PC does not let the connector answer these (KesherAI › Settings › Use KesherAI from other apps › let the connected app answer approval cards)." : ""].filter(Boolean).join("\n\n");
}

/**
 * The PC's picture, sound, video and 3D jobs: one line each, with what Cancel or Retry applies to.
 *
 * @param jobs - The rows, newest first.
 * @returns The lines, or "No model jobs."
 */
export function jobsText(jobs: readonly ConnectorJob[]): string {
  if (!jobs.length) return "No model jobs.";
  return jobs.map((j) => `${j.jobId} [${j.state}] ${j.kind}${j.title ? `: ${j.title}` : ""}${j.outputs ? ` (${j.outputs} file${j.outputs === 1 ? "" : "s"}${j.firstFile ? `, ${j.firstFile}` : ""})` : ""}${j.error ? ` - ${j.error}` : ""}${j.canRetry ? " [can retry]" : ""}`).join("\n");
}

/**
 * The PC's version and its update, in words: installed and latest, what is new, what the update waits for, and what
 * Claude may do next (the `kesher_updates` actions).
 *
 * @param u - The PC's update facts.
 * @param done - A line about what was just done (`update-act`), shown first.
 * @returns The text.
 */
export function updateText(u: ConnectorUpdate, done = ""): string {
  const head = u.installing
    ? `Updating now: ${u.installed}${u.latest ? ` -> ${u.latest}` : ""}${u.step ? ` (${u.step})` : ""}. KesherAI restarts when it is done and is offline for a few minutes.`
    : u.restartRequired
      ? `Installed${u.latest ? ` ${u.latest}` : ""}; KesherAI restarts into it.`
      : u.newer && u.latest
        ? `A newer version is out: ${u.latest} (installed: ${u.installed}).`
        : u.building
          ? `Installed: ${u.installed}. ${u.building} is out but its installer for this PC is still being built${u.buildEstMinutes ? ` (${minutesText(u.buildEstMinutes)} to go)` : ""}; check again in a few minutes.`
          : `Up to date: ${u.installed}${u.checkError ? " (as far as known: the check could not reach GitHub)" : ""}.`;
  const notes = u.newer && u.notes.length ? `What is new:\n${u.notes.map((n) => `- ${n}`).join("\n")}` : "";
  const waits = u.holding
    ? `The update waits for ${u.holding} thing${u.holding === 1 ? "" : "s"} running now:\n${u.waits.map((w) => `- ${w.what}${w.why ? ` (${w.why})` : ""}`).join("\n")}`
    : u.newer && !u.installing ? "Nothing running holds the update." : "";
  const mode = u.newer && !u.installing ? `Install when free: ${u.whenFree ? "on (it installs by itself once nothing runs)" : "off"}.` : "";
  const next = u.newer && !u.installing && !u.restartRequired
    ? `Next: action when_free installs it once the PC is free${u.holding ? "" : " (that is now)"}; action now with confirm stops everything that runs and installs at once (what ran comes back after the restart).${u.holding && !u.canForce ? " Some running work cannot be resumed after a cut; prefer when_free." : ""}`
    : "";
  return [done, head, u.error ? `Last install error: ${u.error}` : "", u.checkError && (u.newer || u.building) ? `Check: ${u.checkError}` : "", notes, waits, mode, next].filter(Boolean).join("\n");
}

/** Most rows `kesher_tasks` may return with `limit`, and the most actions one `kesher_task_batch` call may carry. */
export const TASKS_LIMIT_MAX = 200;
export const TASK_BATCH_MAX = 20;

/** The `since` argument of `kesher_tasks`: only the rows that changed after this point (ISO time or ms since epoch). */
export const SINCE_SCHEMA = { type: ["string", "integer"], description: "Only what changed after this point (kesher_tasks: the changed tasks; kesher_task: the task with only the newer steps, or \"Nothing changed\"): an ISO time or milliseconds since epoch. Use the `now` the last answer gave." } as const;

/**
 * Reads a `since` argument.
 *
 * @param since - ISO text or ms (undefined means no delta).
 * @returns The ms, undefined when absent, or a refusal text.
 */
export function sinceOf(since: unknown): number | undefined | { fault: string } {
  if (since === undefined || since === null || since === "") return undefined;
  const ms = typeof since === "number" ? since : typeof since === "string" ? (/^\d{9,}$/.test(since.trim()) ? Number(since) : Date.parse(since)) : NaN;
  return Number.isFinite(ms) && ms >= 0 ? ms : { fault: `Bad since: ${String(since).slice(0, 40)}. Use an ISO time (2026-12-20T10:00:00Z) or milliseconds since epoch.` };
}

/** A refusal for a bad `since` argument, or undefined when it is fine. */
export function sinceFault(since: unknown): string | undefined {
  const r = sinceOf(since);
  return typeof r === "object" ? r.fault : undefined;
}

/** Column names `kesher_tasks` accepts in `fields`. */
export const TASK_LIST_FIELDS = ["id", "state", "title", "kind", "executor", "model", "queue", "steps", "attention", "updatedAt"] as const;
/** Column names `kesher_task` accepts in `fields`: the list's plus the detail parts. */
export const TASK_DETAIL_FIELDS = [...TASK_LIST_FIELDS, "branch", "result", "latest_steps", "changes"] as const;

/** The `fields` argument of the tool schemas: a list of column names (checked against the valid list by `fieldsFault`). */
export const FIELDS_SCHEMA = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 16, description: "Token saver: only these columns (kesher_tasks: id, state, title, kind, executor, model, queue, steps, attention, updatedAt; kesher_task adds branch, result, latest_steps, changes). Unknown names are refused." } as const;

/**
 * Checks a `fields` argument.
 *
 * @param fields - The tool argument (undefined means all columns).
 * @param valid - The column names the tool accepts.
 * @returns A refusal naming the valid list, or undefined when the argument is fine.
 */
export function fieldsFault(fields: unknown, valid: readonly string[]): string | undefined {
  if (fields === undefined || fields === null) return undefined;
  const bad = !Array.isArray(fields) || !fields.length ? [String(fields)] : fields.filter((f) => typeof f !== "string" || !valid.includes(f)).map(String);
  return bad.length ? `Unknown field${bad.length === 1 ? "" : "s"}: ${bad.join(", ")}. Valid fields: ${valid.join(", ")}.` : undefined;
}

/** The valid column names of a `fields` argument, deduplicated in order (empty when none or invalid). */
function taskFieldsList(fields: unknown, valid: readonly string[]): string[] {
  return Array.isArray(fields) && !fieldsFault(fields, valid) ? [...new Set(fields as string[])] : [];
}

/** One column of a task row as text. */
function taskColumn(t: ConnectorTaskRow, f: string): string {
  switch (f) {
    case "id": return t.taskId;
    case "state": return t.state;
    case "title": return t.title;
    case "kind": return t.kind ?? "";
    case "executor": return t.executor;
    case "model": return t.model ?? "";
    case "queue": return t.queuePos ? String(t.queuePos) : "";
    case "steps": return t.steps ? `${t.steps}${t.estSteps ? `/~${t.estSteps}` : ""}` : "";
    case "attention": return t.attention ?? "";
    case "updatedAt": return t.updatedAt ? new Date(t.updatedAt).toISOString() : "";
    default: return "";
  }
}

/** The list as a header line plus one `|`-separated line per task, with only the chosen columns. */
function taskColumnsText(tasks: readonly ConnectorTaskRow[], fields: readonly string[]): string {
  return [fields.join(" | "), ...tasks.map((t) => fields.map((f) => taskColumn(t, f)).join(" | "))].join("\n");
}

/**
 * One task with only the chosen columns (`kesher_task` with `fields`): `name: value` lines, empty values left out.
 *
 * @param a - An answer that holds a task.
 * @param fields - Valid names from `TASK_DETAIL_FIELDS`.
 * @returns The text.
 */
export function taskFieldsText(a: ConnectorAnswer, fields: unknown): string {
  const list = taskFieldsList(fields, TASK_DETAIL_FIELDS);
  if (!list.length) return taskText(a);
  const t = a.task!;
  const r = t.review;
  return list.map((f) => {
    const v = f === "branch" ? t.branch ?? "" : f === "result" ? t.result ?? t.cause ?? "" : f === "latest_steps" ? t.stepLog.map((s) => `${s.tool}${s.target ? ` ${s.target}` : ""}${s.error ? " (failed)" : ""}`).join("; ") : f === "changes" ? (r ? `${r.totalFiles} files, +${r.added} -${r.removed}: ${r.files.slice(0, 30).map((x) => x.path).join(", ")}` : "") : taskColumn(t, f);
    return v ? `${f}: ${v}` : "";
  }).filter(Boolean).join("\n");
}

/**
 * `kesher_task` with its token savers: `fields` keeps only the chosen columns; `since` answers "Nothing changed since ..." when the task did not
 * change after that point, else the task with only the steps newer than `since` (steps without a time are kept) and the `now` to pass next time.
 *
 * @param a - An answer that holds a task (`a.at` is the PC's clock).
 * @param opts - `fields` and `since` from the tool's arguments.
 * @returns The text (a refusal text for a bad `since`).
 */
export function taskShapedText(a: ConnectorAnswer, opts: { fields?: unknown; since?: unknown } = {}): string {
  const since = sinceOf(opts.since);
  if (since === undefined) return taskFieldsText(a, opts.fields);
  if (typeof since === "object") return since.fault;
  const t = a.task!;
  const now = a.at ?? Date.now();
  const iso = new Date(since).toISOString();
  const nowText = `now=${now} (${new Date(now).toISOString()}); pass it as since next time.`;
  if (t.updatedAt !== undefined && t.updatedAt <= since) return `Nothing changed since ${iso}. ${nowText}`;
  const stepLog = t.stepLog.filter((s) => s.at === undefined || s.at > since);
  return `Changed since ${iso}: ${stepLog.length} of ${t.stepLog.length} latest steps are newer. ${nowText}\n${taskFieldsText({ ...a, task: { ...t, stepLog } }, opts.fields)}`;
}

/**
 * `kesher_tasks` with the token savers: `limit` keeps only the newest rows; `fields` keeps only the chosen columns; `summary` returns counts by state and
 * only the tasks that need action (waiting for the owner, failed, partial), one line each.
 *
 * @param tasks - The rows the PC sent.
 * @param opts - `summary`, `limit`, `fields` and `since` (with `now`, the PC's clock) from the tool's arguments (anything else is ignored).
 * @returns The text.
 */
export function tasksShapedText(tasks: readonly ConnectorTaskRow[], opts: { summary?: unknown; limit?: unknown; fields?: unknown; since?: unknown; now?: number } = {}): string {
  const since = sinceOf(opts.since);
  if (since === undefined) return tasksBody(tasks, opts);
  if (typeof since === "object") return since.fault;
  const now = opts.now ?? Date.now();
  const changed = tasks.filter((t) => (t.updatedAt ?? 0) > since);
  return `Changed since ${new Date(since).toISOString()}: ${changed.length} of ${tasks.length} tasks. now=${now} (${new Date(now).toISOString()}); pass it as since next time.\n${changed.length ? tasksBody(changed, opts) : "Nothing changed."}`;
}

/** The body of {@link tasksShapedText} (the token savers). */
function tasksBody(tasks: readonly ConnectorTaskRow[], opts: { summary?: unknown; limit?: unknown; fields?: unknown }): string {
  const fields = taskFieldsList(opts.fields, TASK_LIST_FIELDS);
  const rows = (list: readonly ConnectorTaskRow[]): string => (fields.length && list.length ? taskColumnsText(list, fields) : tasksText(list));
  const limit = typeof opts.limit === "number" && Number.isInteger(opts.limit) && opts.limit > 0 ? Math.min(opts.limit, TASKS_LIMIT_MAX) : undefined;
  if (opts.summary !== true) return rows(limit ? tasks.slice(-limit) : tasks);
  const counts = new Map<string, number>();
  for (const t of tasks) counts.set(t.state, (counts.get(t.state) ?? 0) + 1);
  const head = `${tasks.length} tasks: ${[...counts].map(([state, n]) => `${n} ${state}`).join(", ") || "none"}`;
  const needs = tasks.filter((t) => t.attention === "needs-you" || t.state === "failed" || t.state === "partial");
  const shown = limit ? needs.slice(-limit) : needs;
  return shown.length ? `${head}\nNeed action (${needs.length}):\n${rows(shown)}` : `${head}\nNothing needs action.`;
}

/** The hub's and the PC's `kesher_task_batch` tool: several task actions in one call (saves a round trip each). */
export const TASK_BATCH_TOOL = {
  name: "kesher_task_batch",
  description: `Does up to ${TASK_BATCH_MAX} kesher_task_action steps in one call, in order (run, queue, unqueue, stop, assign, done, model), and answers one short line per task: ok or why it was refused. A refused step does not stop the others. Same rules as kesher_task_action (assign to a running task needs confirm).`,
  inputSchema: {
    type: "object",
    properties: {
      actions: {
        type: "array",
        minItems: 1,
        maxItems: TASK_BATCH_MAX,
        items: {
          type: "object",
          properties: {
            taskId: { type: "string", pattern: "^[\\w-]{1,64}$" },
            action: { type: "string", enum: [...CONNECTOR_ACTIONS] },
            to: { type: "string", description: "assign only." },
            confirm: { type: "boolean", description: "assign only: yes to stopping a running task first." },
            note: { type: "string", maxLength: 200, description: "done only: the commit or file." },
            model: { type: "string", maxLength: 80, description: "model only." },
          },
          required: ["taskId", "action"],
          additionalProperties: false,
        },
      },
    },
    required: ["actions"],
    additionalProperties: false,
  },
} as const;

/**
 * The queries behind one `kesher_task_batch` call (each is an `action` query for the PC).
 *
 * @param args - The tool's arguments.
 * @returns The queries (without ids), or the reason the call is refused.
 */
export function taskBatchQueries(args: Record<string, unknown>): { queries: Array<Record<string, unknown>> } | { fault: string } {
  const list = args.actions;
  if (!Array.isArray(list) || !list.length) return { fault: "actions must be a non-empty list." };
  if (list.length > TASK_BATCH_MAX) return { fault: `At most ${TASK_BATCH_MAX} actions in one call.` };
  const queries: Array<Record<string, unknown>> = [];
  for (const [i, x] of list.entries()) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return { fault: `Action ${i + 1} is not an object.` };
    const a = x as Record<string, unknown>;
    queries.push({ op: "action", taskId: a.taskId, action: a.action, to: a.to, confirm: a.confirm, note: a.note, model: a.model });
  }
  return { queries };
}

/**
 * The answer of a batch: one line per action.
 *
 * @param rows - Per action: its task, what was asked, and the PC's answer (ok, and its words).
 * @returns The text, with the count of refused steps on the first line.
 */
export function taskBatchText(rows: ReadonlyArray<{ taskId: string; action: string; ok: boolean; text: string }>): string {
  const bad = rows.filter((r) => !r.ok).length;
  const lines = rows.map((r) => `${r.taskId} ${r.action}: ${r.ok ? "ok" : "refused"}${r.text ? ` - ${r.text}` : ""}`);
  return [bad ? `${rows.length - bad} of ${rows.length} done, ${bad} refused.` : `All ${rows.length} done.`, ...lines].join("\n");
}
