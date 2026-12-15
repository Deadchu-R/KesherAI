/**
 * The plain-text answers of the Claude connector's tools (what the model reads; the views draw the same data).
 * Shared by the hub's MCP server (apps/hub/src/mcp.ts) and KesherAI's own MCP server (the Claude Desktop extension),
 * so Claude sees the same words from both. Plain data in, a string out; no Node or browser API.
 */
import type { ConnectorAgent, ConnectorApproval, ConnectorJob, ConnectorTaskRow, ConnectorUpdate } from "./hub-connector.js";
import type { ConnectorAnswer } from "./hub-connector.js";
import type { ProviderQuota } from "./provider-quotas.js";

/**
 * The task list: one line per task.
 *
 * @param tasks - The rows.
 * @returns The lines, or "No tasks match."
 */
export function tasksText(tasks: readonly ConnectorTaskRow[]): string {
  return tasks.length ? tasks.map((t) => `${t.taskId} [${t.state}] ${t.title}${t.attention === "needs-you" ? ` ⚠ waits for you${t.attentionReason ? ` (${t.attentionReason})` : ""}` : ""}${t.overlaps?.length ? ` ⚠ may collide with ${t.overlaps.join(", ")}` : ""} (${t.kind ? `${t.kind}, ` : ""}${t.executor}${t.queuePos ? `, #${t.queuePos} in line` : ""}${t.steps ? `, step ${t.steps}${t.estSteps ? ` of ~${t.estSteps}` : ""}` : ""})`).join("\n") : "No tasks match.";
}

/**
 * One task: a line of facts, the result, and the newest steps.
 *
 * @param a - An answer that holds a task.
 * @returns The text.
 */
export function taskText(a: ConnectorAnswer): string {
  const t = a.task!;
  const head = `${t.taskId} [${t.state}] ${t.title} (${[t.kind, t.executor, t.model, t.branch, t.steps ? `step ${t.steps}${t.estSteps ? ` of ~${t.estSteps}` : ""}` : ""].filter(Boolean).join(", ")})`;
  const steps = t.stepLog.map((s) => `- ${s.tool}${s.target ? ` ${s.target}` : ""}${s.error ? " (failed)" : ""}`);
  const r = t.review;
  const review = r ? [`Changes: ${r.totalFiles} files, +${r.added} -${r.removed}${r.decision ? `; owner answered: ${r.decision}` : "; only the owner can approve, reject or ask for changes"}`, ...r.files.slice(0, 30).map((f) => `- ${f.path} ${f.binary ? "(binary)" : `+${f.added} -${f.removed}`}`), r.diff ? `Diff (cut):\n${r.diff}` : ""].filter(Boolean).join("\n") : "";
  return [head, t.result || t.cause ? `Result: ${t.result ?? t.cause}` : "", steps.length ? `Latest steps:\n${steps.join("\n")}` : "", review].filter(Boolean).join("\n");
}

/**
 * What is left of each provider.
 *
 * @param quotas - The PC's quotas.
 * @returns One line per provider.
 */
export function quotasText(quotas: readonly ProviderQuota[]): string {
  return quotas.map((q) => `${q.name}: ${q.state}${q.tokensToday ? ` · ${q.tokensToday} tokens today` : ""}${q.state === "out" && q.until ? ` · not before ${new Date(q.until).toISOString().slice(0, 16)}Z` : ""}${q.bars.map((b) => ` · ${b.label} ${typeof b.left === "number" ? `${Math.round(b.left * 100)}% left` : typeof b.used === "number" ? `${b.used}${b.limit ? `/${b.limit}` : ""} used` : "?"}${b.resetAt ? ` (back ${new Date(b.resetAt).toISOString().slice(0, 16)}Z)` : ""}${b.outAt && (!b.resetAt || b.outAt < b.resetAt) ? ` (at this pace empty ${new Date(b.outAt).toISOString().slice(0, 16)}Z)` : ""}`).join("")}${todayTasksText(q)}`).join("\n") || "No quotas reported.";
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
  return ` · today: ${b.done} of ${b.tasks} tasks done${b.successPct !== undefined ? `, ${b.successPct}% on its side` : ""} (${theirs} failed on its side: ${b.server} server, ${b.failed} model, ${b.limited} limits; ${b.stopped} stopped by KesherAI, not counted${q.today ? `; ${q.today.runs} attempts` : ""})`;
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
          ? `Installed: ${u.installed}. ${u.building} is out but its installer for this PC is still being built; check again in a few minutes.`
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
