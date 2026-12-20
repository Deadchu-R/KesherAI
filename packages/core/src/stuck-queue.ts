/**
 * Smart task sharing (Roee, 19.12): when tasks sit on an executor that cannot run now while another eligible provider is
 * idle, the lead chat asks ONE grouped question. Nothing moves without the owner's answer. This file is pure: the caller
 * passes the queue and the providers' state and gets the stuck groups, the suggested targets, the question and the
 * decision-log rows. The same question goes to the lead chat, the phone/remote and the connector.
 */
import { safeForRelay, type InboxExecutor, type InboxTaskView } from "@kesher/shared";

/** Why an executor cannot run its tasks now. */
export type BlockReason = "quota-out" | "waiting-run" | "not-answering" | "cap-reached" | "outside-hours";

/** One provider's state, as the caller knows it. */
export interface ProviderState {
  executor: Exclude<InboxExecutor, "auto">;
  /** Why it cannot run now (absent: it can). */
  blocked?: { reason: BlockReason; until?: number };
  /** It has a free slot and nothing running. */
  idle: boolean;
}

/** A task the rules may move. */
export type StuckTask = Pick<InboxTaskView, "id" | "title" | "status" | "runBy" | "kind" | "risk" | "maxFiles" | "allowedPaths" | "sensitivity" | "onlyThis" | "size">;

/** One suggested move. */
export interface StuckMove {
  id: string;
  title: string;
  from: string;
  to?: string;
  /** English reason when no target fits. */
  noTarget?: string;
}

/** One group: the tasks stuck on one executor and why. */
export interface StuckGroup {
  executor: string;
  reason: BlockReason;
  until?: number;
  moves: StuckMove[];
}

/** The grouped question for the owner. */
export interface StuckQuestion {
  /** Stable over the same set of tasks (the cool-down key). */
  key: string;
  groups: StuckGroup[];
  text: string;
  /** The buttons: move all (the suggested targets), choose per task, wait. */
  buttons: Array<{ id: "move-all" | "choose" | "wait"; label: string }>;
  /** Idle providers with capacity (flag), and a note when "claude" is meant. */
  notes: string[];
}

const WAITING = new Set(["waiting", "queued", "deferred-quota"]);

/** Local model runs only 23:00-08:00. */
export function localHoursOpen(now: Date): boolean {
  const h = now.getHours();
  return h >= 23 || h < 8;
}

/**
 * Whether a task may go to an executor (the owner's rules): sensitive never to GhostCLI; Gemini free = research only;
 * Gemini code = low risk and at most 4 files; Claude Code only for bigger tasks; local only 23:00-08:00 and small.
 *
 * @param t - The task.
 * @param to - The target executor.
 * @param now - The clock.
 * @returns `ok`, or `why` (English).
 */
export function eligibleFor(t: StuckTask, to: string, now: Date): { ok: boolean; why?: string } {
  if (to === "claude") return { ok: false, why: "claude is Claude's own agent and never runs by itself; use claude-code" };
  if (to === "ghostcli" || to === "opencode") {
    if (to === "ghostcli") {
      const s = safeForRelay({ ...t, allowedPaths: t.allowedPaths ?? [] } as Parameters<typeof safeForRelay>[0]);
      if (!s.ok) return { ok: false, why: `not to GhostCLI: ${s.why}` };
    }
    return t.kind === "research" || t.kind === "design" ? { ok: false, why: `${to} takes code tasks only` } : { ok: true };
  }
  if (to === "gemini") return t.kind === "research" ? { ok: true } : { ok: false, why: "Gemini free is research only" };
  if (to === "gemini-code") {
    if (t.kind === "research") return { ok: false, why: "Gemini code takes code tasks" };
    if (t.risk !== "low" || t.maxFiles > 4) return { ok: false, why: "Gemini code takes low risk, up to 4 files" };
    return { ok: true };
  }
  if (to === "opus" || to === "codex" || to === "claude-code") {
    return t.size === "L" || t.maxFiles > 10 ? { ok: true } : { ok: false, why: "Claude takes only bigger tasks" };
  }
  if (to === "local") {
    if (!localHoursOpen(now)) return { ok: false, why: "local runs only 23:00-08:00" };
    return t.maxFiles <= 4 && t.risk === "low" ? { ok: true } : { ok: false, why: "local takes small low-risk tasks" };
  }
  if (to === "antigravity") return { ok: false, why: "Antigravity needs the owner's Run" };
  return { ok: false, why: `unknown executor ${to}` };
}

/**
 * Finds the stuck queues and suggests a target per task.
 *
 * @param tasks - Every task in the queue.
 * @param providers - Each provider's state.
 * @param now - The clock.
 * @returns The groups (empty when nothing is stuck or no provider is idle).
 */
export function detectStuck(tasks: StuckTask[], providers: ProviderState[], now: Date): StuckGroup[] {
  const idle = providers.filter((p) => p.idle && !p.blocked).map((p) => p.executor);
  if (!idle.length) return [];
  const groups: StuckGroup[] = [];
  for (const p of providers) {
    if (!p.blocked) continue;
    const mine = tasks.filter((t) => WAITING.has(t.status) && t.runBy === p.executor && !t.onlyThis);
    if (!mine.length) continue;
    const moves: StuckMove[] = mine.map((t) => {
      const to = idle.find((e) => e !== p.executor && eligibleFor(t, e, now).ok);
      if (to) return { id: t.id, title: t.title, from: p.executor, to };
      const why = idle.filter((e) => e !== p.executor).map((e) => `${e}: ${eligibleFor(t, e, now).why}`).join("; ");
      return { id: t.id, title: t.title, from: p.executor, noTarget: why || "no idle provider" };
    });
    if (moves.some((m) => m.to)) groups.push({ executor: p.executor, reason: p.blocked.reason, until: p.blocked.until, moves });
  }
  return groups;
}

/** Idle providers with capacity while eligible work waits elsewhere (a flag, not a question). */
export function idleFlags(tasks: StuckTask[], providers: ProviderState[], now: Date): string[] {
  const out: string[] = [];
  for (const p of providers) {
    if (!p.idle || p.blocked) continue;
    const n = tasks.filter((t) => WAITING.has(t.status) && t.runBy !== p.executor && !t.onlyThis && eligibleFor(t, p.executor, now).ok).length;
    if (n) out.push(`${p.executor} is idle with capacity; ${n} waiting task(s) fit it.`);
  }
  return out;
}

const REASON_TEXT: Record<BlockReason, string> = {
  "quota-out": "quota is out",
  "waiting-run": "waiting for your Run",
  "not-answering": "not answering",
  "cap-reached": "its cap is reached",
  "outside-hours": "outside its hours",
};

/**
 * Builds the one grouped question, or undefined when nothing is stuck or the same set was asked within the cool-down.
 *
 * @param tasks - Every task.
 * @param providers - Provider states.
 * @param now - The clock.
 * @param asked - Key to time of the last ask (the caller keeps it).
 * @param cooldownMs - The cool-down (default 6 hours).
 */
export function buildStuckQuestion(tasks: StuckTask[], providers: ProviderState[], now: Date, asked: ReadonlyMap<string, number> = new Map(), cooldownMs = 6 * 3600_000): StuckQuestion | undefined {
  const groups = detectStuck(tasks, providers, now);
  if (!groups.length) return undefined;
  const key = groups.flatMap((g) => g.moves.filter((m) => m.to).map((m) => m.id)).sort().join(",");
  const last = asked.get(key);
  if (last !== undefined && now.getTime() - last < cooldownMs) return undefined;
  const lines: string[] = [];
  for (const g of groups) {
    const until = g.until ? ` until ${new Date(g.until).toISOString().slice(0, 16).replace("T", " ")}` : "";
    lines.push(`${g.executor}: ${REASON_TEXT[g.reason]}${until}.`);
    for (const m of g.moves) lines.push(m.to ? `- ${m.id} ${m.title} -> ${m.to}` : `- ${m.id} ${m.title} (stays: ${m.noTarget})`);
  }
  const notes = idleFlags(tasks, providers, now);
  if (tasks.some((t) => t.runBy === "claude" && WAITING.has(t.status))) notes.push('Executor "claude" means Claude\'s own agent, which never runs by itself; claude-code does.');
  return {
    key,
    groups,
    text: `Some tasks are stuck. Move them?\n${lines.join("\n")}${notes.length ? `\n${notes.join("\n")}` : ""}`,
    buttons: [
      { id: "move-all", label: "Move all" },
      { id: "choose", label: "Choose per task" },
      { id: "wait", label: "Wait" },
    ],
    notes,
  };
}

/** A decision-log row for the owner's answer (no task text beyond ids). */
export function stuckDecisionRow(q: StuckQuestion, answer: "move-all" | "choose" | "wait", at: number): { at: number; what: "stuck-queue"; key: string; answer: string; moves: Array<{ id: string; to?: string }> } {
  const moves = answer === "wait" ? [] : q.groups.flatMap((g) => g.moves.map((m) => ({ id: m.id, to: m.to })));
  return { at, what: "stuck-queue", key: q.key, answer, moves };
}
