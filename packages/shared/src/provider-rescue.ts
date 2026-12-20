/**
 * Smart task distribution when a provider is stuck (WORK_LIST 0a): the lead chat ASKS the owner before tasks move off a
 * stuck provider to one that is available. This file is the decision and the words of the ask; it never moves anything.
 *
 * A provider is stuck when it is out of quota (or capped, rate-limited, cooling down), when it needs the owner's Run
 * tap (Antigravity), or when its recent runs keep failing. The placement rules (the owner's, Dec 2026):
 * - a task with sensitive words never goes to GhostCLI (a relay), nor to a service that may train;
 * - research goes only to the free Gemini key;
 * - the local model takes tasks only from 23:00 to 08:00 and never while a game runs;
 * - Antigravity needs the owner's OK for every run, so its tasks go to GhostCLI (never TO Antigravity: it would only
 *   wait for a tap), and a task GhostCLI may not take stays and waits for the owner's Run;
 * - nothing that costs extra money, nothing that keeps failing, no bouncing back (see {@link failoverBlock}).
 *
 * Pure (no I/O, no clock of its own), so the PC, the lead chat, the connector in remote and the tests share it.
 */
import { failoverBlock, failoverOrder, EXECUTOR_NAMES, FAILOVER_DEFAULTS, MAX_QUOTA_MOVES, type ExecutorRoom, type FailoverSettings, type FailoverTarget, type FailoverTask } from "./quota-failover.js";
import type { InboxExecutor } from "./task-inbox.js";

/** Why a provider is stuck. */
export type StuckWhy = "quota" | "needs-run" | "failing";

/** A task as the rescue sees it: the failover view plus the words to show. */
export interface RescueTask extends FailoverTask {
  id: string;
  title: string;
  /** How long it has waited in its line (ms); a Run-gated task counts as stuck only after {@link NEEDS_RUN_WAIT_MS}. */
  waitedMs?: number;
}

/** How long a task waits for the owner's Run tap before the rescue asks about moving it (2 hours). */
export const NEEDS_RUN_WAIT_MS = 2 * 3_600_000;

/** What the rescue knows about the moment. */
export interface RescueContext {
  /** The clock (a Date or ms); the local hour of the PC decides the local model's window. */
  now: Date | number;
  /** A game runs now: the local model stays off. */
  gameRunning: boolean;
}

/** The local model's hours: from 23:00 until 08:00 (the PC's local clock). */
export const LOCAL_HOURS = { from: 23, to: 8 } as const;

/**
 * Whether the local model may take work now: inside 23:00-08:00 and no game running.
 *
 * @param ctx - The moment.
 * @returns True when allowed.
 */
export function localAllowedNow(ctx: RescueContext): boolean {
  if (ctx.gameRunning) return false;
  const hour = new Date(ctx.now).getHours();
  return hour >= LOCAL_HOURS.from || hour < LOCAL_HOURS.to;
}

/** One executor's stuck state, or undefined when it is fine. */
function stuckOf(room: ExecutorRoom | undefined, t: RescueTask): StuckWhy | undefined {
  if (!room) return undefined;
  if (room.failing) return "failing";
  if (!room.open) return "quota";
  // Antigravity with quota still waits for the owner's tap: a task that waited long enough is stuck.
  if (room.needsTap && t.status === "waiting" && (t.waitedMs ?? 0) >= NEEDS_RUN_WAIT_MS) return "needs-run";
  return undefined;
}

/**
 * Why a task may not be rescued to an executor (the placement rules above on top of {@link failoverBlock}), or undefined.
 *
 * @param t - The task.
 * @param to - The executor.
 * @param room - Its room now.
 * @param ctx - The moment.
 */
export function rescueBlock(t: RescueTask, to: FailoverTarget, room: ExecutorRoom | undefined, ctx: RescueContext): string | undefined {
  // The owner's rules first, so the reason names the rule, not a generic block.
  if (t.sensitive && to === "ghostcli") return "a task with sensitive words never goes to GhostCLI";
  if (t.kind === "research" && to !== "gemini") return "research goes only to the free Gemini key";
  if (to === "antigravity") return "Antigravity needs the owner's OK for every run";
  if (to === "local" && !localAllowedNow(ctx)) return ctx.gameRunning ? "the local model stays off while a game runs" : "the local model runs only from 23:00 to 08:00";
  return failoverBlock(t, to, room);
}

/** A group of tasks that would move from one provider to another (one question to the owner). */
export interface RescueProposal {
  from: Exclude<InboxExecutor, "auto">;
  to: FailoverTarget;
  why: StuckWhy;
  /** When `from` is expected back (ms), when known. */
  back?: number;
  tasks: { id: string; title: string }[];
}

/** A task that stays where it is, with the reason (for the ask: "left alone"). */
export interface RescueHeld {
  id: string;
  title: string;
  from: Exclude<InboxExecutor, "auto">;
  why: string;
}

/** The result of {@link planRescue}. */
export interface RescuePlan {
  proposals: RescueProposal[];
  held: RescueHeld[];
}

const MOVABLE = new Set(["waiting", "queued", "deferred-quota"]);

/**
 * Plans the moves off stuck providers. Only tasks that have not started move; "only this executor", Claude's own agent
 * and tasks that already moved too often stay. Antigravity's tasks go to GhostCLI only; every other task goes to the
 * open executor with the most allowance left that the rules allow (the settings' order breaks ties).
 *
 * @param tasks - The tasks (all of them: the rescue picks the ones on a stuck provider).
 * @param rooms - Each executor's room now.
 * @param ctx - The moment.
 * @param s - The failover settings (its switch and its order).
 * @returns The proposals (grouped by from → to) and the tasks that stay.
 */
export function planRescue(tasks: readonly RescueTask[], rooms: Partial<Record<Exclude<InboxExecutor, "auto">, ExecutorRoom>>, ctx: RescueContext, s: FailoverSettings = FAILOVER_DEFAULTS): RescuePlan {
  const plan: RescuePlan = { proposals: [], held: [] };
  if (!s.enabled) return plan;
  const groups = new Map<string, RescueProposal>();
  for (const t of tasks) {
    if (!MOVABLE.has(t.status) || t.onlyThis || t.runBy === "opus" || (t.moves ?? 0) >= MAX_QUOTA_MOVES) continue;
    const why = stuckOf(rooms[t.runBy], t);
    if (!why) continue;
    const here = rooms[t.runBy];
    const candidates = (t.runBy === "antigravity" ? (["ghostcli"] as FailoverTarget[]) : failoverOrder(t, s)).filter((to) => to !== t.runBy && to !== t.movedFrom?.from && !t.movedFrom?.via?.includes(to));
    const reasons: string[] = [];
    const ok: FailoverTarget[] = [];
    for (const to of candidates) {
      const block = rescueBlock(t, to, rooms[to], ctx);
      if (block) reasons.push(block);
      else ok.push(to);
    }
    const to = [...ok].sort((a, b) => (rooms[b]?.left ?? 0.5) - (rooms[a]?.left ?? 0.5))[0];
    if (!to) {
      plan.held.push({ id: t.id, title: t.title, from: t.runBy, why: reasons[0] ?? "no other provider may take it" });
      continue;
    }
    const key = `${t.runBy}>${to}`;
    const g = groups.get(key) ?? { from: t.runBy, to, why, ...(here?.until ? { back: here.until } : {}), tasks: [] };
    g.tasks.push({ id: t.id, title: t.title });
    groups.set(key, g);
  }
  plan.proposals = [...groups.values()];
  return plan;
}

/**
 * A stable key of a proposal (provider pair and task ids), so the same question is not asked twice for the same state.
 *
 * @param p - The proposal.
 */
export function rescueKey(p: RescueProposal): string {
  return `${p.from}>${p.to}:${p.tasks.map((x) => x.id).sort().join(",")}`;
}

const WHY_WORDS: Record<StuckWhy, string> = { quota: "is out of quota", "needs-run": "waits for your Run tap", failing: "keeps failing" };

/**
 * The ask for the lead chat: English for Claude, with the Hebrew question for the owner. It says what is stuck, which
 * tasks would move where, and that nothing moves until the owner answers yes.
 *
 * @param plan - From {@link planRescue}, already without the proposals asked before.
 * @returns The text, or undefined when there is nothing to ask.
 */
export function rescueAsk(plan: RescuePlan): string | undefined {
  if (!plan.proposals.length) return undefined;
  const lines = plan.proposals.map((p) => {
    const ids = p.tasks.slice(0, 5).map((x) => `${x.id} "${x.title.slice(0, 50)}"`).join("; ");
    return `- ${EXECUTOR_NAMES[p.from]} ${WHY_WORDS[p.why]}: move ${p.tasks.length} task${p.tasks.length === 1 ? "" : "s"} to ${EXECUTOR_NAMES[p.to]} (${ids}${p.tasks.length > 5 ? `, +${p.tasks.length - 5}` : ""}).`;
  });
  const held = plan.held.length ? `\nLeft where they are: ${plan.held.slice(0, 5).map((h) => `${h.id} (${h.why})`).join("; ")}.` : "";
  return `A provider is stuck. Ask the owner before moving anything:\n${lines.join("\n")}${held}\nשאל את הבעלים: להעביר את המשימות? שום דבר לא זז בלי תשובה.`;
}
