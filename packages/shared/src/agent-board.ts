/**
 * "All agents in one place" (Padius lessons, WORK_LIST 05 and 07): one clear status per agent task and a warning when
 * two active tasks may change the same files. Pure functions, no network and no React, so the Tasks page, the chat
 * surface, the phone and watch notification text and the MCP connector all say the same thing.
 *
 * Status ({@link agentStateOf}): `working` (running), `needs-you` (it waits for the person: an approval, a "Run this?"
 * ask, partial work to look at, a quota stop, or it was stopped for no progress and put back), `done`, `failed`,
 * `queued` (waiting its turn) or `idle` (skipped). Ownership ({@link findOverlaps}): the task's own `allowedPaths`
 * (what it may change) minus its `forbiddenPaths`; two active tasks collide when a path of one can reach a path of the
 * other. A task with no allowed paths declares no ownership and is never reported (it would collide with everything).
 */
import type { InboxStatus } from "./task-inbox.js";

/** The one status an agent task shows. */
export type AgentState = "working" | "needs-you" | "done" | "failed" | "queued" | "idle";

/** Every state, for checking untrusted input. */
export const AGENT_STATES: readonly AgentState[] = ["working", "needs-you", "done", "failed", "queued", "idle"];

/** Why a task needs the person (absent unless the state is `needs-you`). */
export type AttentionReason = "approval" | "run-ask" | "partial" | "quota" | "stuck";

/** Every reason, for checking untrusted input. */
export const ATTENTION_REASONS: readonly AttentionReason[] = ["approval", "run-ask", "partial", "quota", "stuck"];

/** The fields of a task these functions read (an inbox task view fits). */
export interface AgentTaskLike {
  id: string;
  title: string;
  status: InboxStatus | string;
  allowedPaths?: readonly string[];
  forbiddenPaths?: readonly string[];
  /** An agent step waiting for the person's answer. */
  pending?: { what: string };
  /** A "Run this task?" ask that has not expired (`until`, ms). */
  runAsk?: { until: number };
  /** Times it was stopped for no progress and put back. */
  stuckStops?: number;
}

/** The status of a task and, for `needs-you`, the reason. */
export interface AgentAttention {
  state: AgentState;
  reason?: AttentionReason;
}

/**
 * The one status of a task.
 *
 * @param t - The task.
 * @param now - The clock (ms); a "Run this?" ask that has expired no longer needs the person.
 * @returns The state and, when it waits for the person, why.
 */
export function agentAttentionOf(t: AgentTaskLike, now = Date.now()): AgentAttention {
  switch (t.status) {
    case "running":
      return { state: "working" };
    case "needs-approval":
      return { state: "needs-you", reason: "approval" };
    case "partial":
      return { state: "needs-you", reason: "partial" };
    case "deferred-quota":
      return { state: "needs-you", reason: "quota" };
    case "done":
      return { state: "done" };
    case "failed":
    case "declined":
      return { state: "failed" };
    case "skipped":
      return { state: "idle" };
    default:
      if (t.runAsk && t.runAsk.until > now) return { state: "needs-you", reason: "run-ask" };
      if ((t.stuckStops ?? 0) > 0) return { state: "needs-you", reason: "stuck" };
      return { state: "queued" };
  }
}

/** The status word in Hebrew and English (the chip's text: a status is never shown by colour alone). */
export const AGENT_STATE_WORDS: Readonly<Record<AgentState, { he: string; en: string }>> = {
  working: { he: "עובד", en: "Working" },
  "needs-you": { he: "מחכה לך", en: "Waiting for you" },
  done: { he: "הסתיים", en: "Done" },
  failed: { he: "נכשל", en: "Failed" },
  queued: { he: "בתור", en: "Queued" },
  idle: { he: "דולג", en: "Skipped" },
};

/** The reason words, for the row's detail line and the notification body. */
const REASON_WORDS: Readonly<Record<AttentionReason, { he: string; en: string }>> = {
  approval: { he: "מבקש אישור לצעד", en: "asks you to approve a step" },
  "run-ask": { he: "מחכה לאישור להרצה", en: "waits for your go to run" },
  partial: { he: "עבודה חלקית לבדיקה", en: "partial work to look at" },
  quota: { he: "המכסה נגמרה, אפשר להריץ שוב", en: "quota ran out, run it again later" },
  stuck: { he: "נעצר בלי התקדמות והוחזר לתור", en: "stopped for no progress and put back" },
};

/**
 * The chip tone of a state (same palette as `statusTone`): good = working or done, warn = needs you, bad = failed.
 *
 * @param s - The state.
 */
export function agentStateTone(s: AgentState): "good" | "warn" | "bad" | "muted" {
  return s === "working" || s === "done" ? "good" : s === "needs-you" ? "warn" : s === "failed" ? "bad" : "muted";
}

/** A short title/body for a phone or watch notification. */
export interface AttentionNote {
  title: string;
  body: string;
}

/**
 * Why a task waits for the person, in words, naming the step of an approval; empty when it does not wait.
 *
 * @param t - The task.
 * @param he - Hebrew text.
 * @param now - The clock (ms).
 */
export function attentionLine(t: AgentTaskLike, he: boolean, now = Date.now()): string {
  const a = agentAttentionOf(t, now);
  if (a.state !== "needs-you" || !a.reason) return "";
  const step = a.reason === "approval" && t.pending?.what ? `: ${t.pending.what}` : "";
  return `${REASON_WORDS[a.reason][he ? "he" : "en"]}${step}`;
}

/**
 * The phone and watch notification text for a task that needs the person (null when it does not). One line each, short
 * enough for a watch card; the title carries the task, the body the reason (an approval names the step).
 *
 * @param t - The task.
 * @param he - Hebrew text.
 * @param now - The clock (ms).
 */
export function attentionNote(t: AgentTaskLike, he: boolean, now = Date.now()): AttentionNote | null {
  const line = attentionLine(t, he, now);
  if (!line) return null;
  const title = he ? `סוכן מחכה לך · ${t.id}` : `Agent waits for you · ${t.id}`;
  return { title: title.slice(0, 60), body: `${t.title.slice(0, 80)} · ${line}`.slice(0, 160) };
}

/** One row of the "all agents" board. */
export interface AgentRow {
  id: string;
  title: string;
  state: AgentState;
  reason?: AttentionReason;
  /** The reason in words (empty unless it needs you). */
  reasonText: { he: string; en: string } | undefined;
}

/** Counts per state and the rows, needs-you first. */
export interface AgentBoard {
  counts: Record<AgentState, number>;
  rows: AgentRow[];
  /** Collisions between active tasks (see {@link findOverlaps}). */
  overlaps: AgentOverlap[];
}

/** The order rows show in: what needs the person first, then what runs, then the rest. */
const STATE_ORDER: Readonly<Record<AgentState, number>> = { "needs-you": 0, failed: 1, working: 2, queued: 3, done: 4, idle: 5 };

/**
 * The board: one row per task with its status, the counts, and the overlaps.
 *
 * @param tasks - The inbox's tasks.
 * @param now - The clock (ms).
 * @param max - Most rows kept (counts and overlaps still cover every task).
 */
export function agentBoardOf(tasks: readonly AgentTaskLike[], now = Date.now(), max = 50): AgentBoard {
  const counts: Record<AgentState, number> = { working: 0, "needs-you": 0, done: 0, failed: 0, queued: 0, idle: 0 };
  const rows = tasks.map((t): AgentRow => {
    const a = agentAttentionOf(t, now);
    counts[a.state]++;
    return { id: t.id, title: t.title, state: a.state, ...(a.reason ? { reason: a.reason } : {}), reasonText: a.reason ? REASON_WORDS[a.reason] : undefined };
  });
  rows.sort((x, y) => STATE_ORDER[x.state] - STATE_ORDER[y.state]);
  return { counts, rows: rows.slice(0, Math.max(0, max)), overlaps: findOverlaps(tasks) };
}

/** What a task owns: the globs it may change and the ones it may not. */
export interface Ownership {
  allow: string[];
  forbid: string[];
}

/**
 * The ownership of a task, cleaned (blank globs and a leading `./` dropped).
 *
 * @param t - The task.
 */
export function ownershipOf(t: Pick<AgentTaskLike, "allowedPaths" | "forbiddenPaths">): Ownership {
  const clean = (l: readonly string[] | undefined) => (l ?? []).map((g) => g.trim().replace(/^\.\//, "")).filter(Boolean);
  return { allow: clean(t.allowedPaths), forbid: clean(t.forbiddenPaths) };
}

/** The fixed folder a glob starts with, up to its first wildcard (`apps/web/src/*.tsx` -> `apps/web/src`, a file -> itself). */
function literalPrefix(glob: string): string {
  const at = glob.search(/[*?[{]/);
  const head = at === -1 ? glob : glob.slice(0, at);
  // A wildcard inside a name (`src/foo*`) leaves a half name: keep only whole folders.
  const whole = at === -1 || head.endsWith("/") ? head : head.slice(0, head.lastIndexOf("/") + 1);
  return whole.replace(/\/+$/, "");
}

/** Whether folder or file `a` is the same as `b` or contains it. */
const contains = (a: string, b: string): boolean => a === "" || b === a || b.startsWith(`${a}/`);

/**
 * Whether two globs can reach the same path. Conservative: it compares the fixed folders the globs start with, so a
 * pair that only meets in theory (`a/*.ts` and `a/sub/x.ts`) still counts, and a pair in different folders never does.
 *
 * @param a - A glob (`.gitignore` style).
 * @param b - Another.
 */
export function globsOverlap(a: string, b: string): boolean {
  const pa = literalPrefix(a);
  const pb = literalPrefix(b);
  return contains(pa, pb) || contains(pb, pa);
}

/**
 * Whether a forbidden glob wholly covers a place: only a whole-folder glob (`dir/**`, `dir/`) or the exact file does.
 * A pattern such as `**\/*.test.ts` or `dir/*.ts` covers only some of a folder, so it never hides a clash.
 */
function forbids(forbidden: string, place: string): boolean {
  const wholeFolder = /\/(\*\*)?$/.test(forbidden) || !/[*?[{]/.test(forbidden);
  const root = literalPrefix(forbidden);
  return wholeFolder && root !== "" && contains(root, literalPrefix(place));
}

/** One collision: two active tasks and the paths where they meet (at most 3 pairs of globs, each as "a ~ b"). */
export interface AgentOverlap {
  a: string;
  b: string;
  /** The shared places, e.g. `apps/web/src/** ~ apps/web/src/pages/X.tsx`. */
  where: string[];
}

/** Whether a task is active: it works, waits for the person or waits its turn (ended and skipped ones do not collide). */
export function isActiveTask(status: string): boolean {
  return status === "running" || status === "needs-approval" || status === "waiting" || status === "queued";
}

/**
 * The collisions among the active tasks (running, asking, waiting or queued). A pair collides when an allowed glob of one
 * overlaps an allowed glob of the other and neither task forbids the more specific of the two. Tasks without allowed
 * paths state no ownership and are skipped.
 *
 * @param tasks - The inbox's tasks.
 * @returns One entry per colliding pair, the smaller id first.
 */
export function findOverlaps(tasks: readonly AgentTaskLike[]): AgentOverlap[] {
  const owned = tasks.filter((t) => isActiveTask(t.status)).map((t) => ({ id: t.id, own: ownershipOf(t) })).filter((x) => x.own.allow.length > 0);
  const out: AgentOverlap[] = [];
  for (let i = 0; i < owned.length; i++) {
    for (let j = i + 1; j < owned.length; j++) {
      const x = owned[i]!;
      const y = owned[j]!;
      const where: string[] = [];
      for (const ga of x.own.allow) {
        for (const gb of y.own.allow) {
          if (!globsOverlap(ga, gb)) continue;
          // The meeting place is the deeper of the two; a forbidden glob of either task that covers it removes the clash.
          const deeper = literalPrefix(ga).length >= literalPrefix(gb).length ? ga : gb;
          const forbidden = [...x.own.forbid, ...y.own.forbid].some((f) => forbids(f, deeper));
          if (!forbidden) where.push(`${ga} ~ ${gb}`);
        }
      }
      if (where.length) {
        const [a, b] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
        out.push({ a, b, where: where.slice(0, 3) });
      }
    }
  }
  return out;
}

/**
 * The one-line warning for a task that overlaps others (empty when it does not).
 *
 * @param id - The task's id.
 * @param overlaps - From {@link findOverlaps}.
 * @param he - Hebrew text.
 */
export function overlapLine(id: string, overlaps: readonly AgentOverlap[], he: boolean): string {
  const others = overlaps.filter((o) => o.a === id || o.b === id).map((o) => (o.a === id ? o.b : o.a));
  if (!others.length) return "";
  const list = others.slice(0, 3).join(", ") + (others.length > 3 ? ` +${others.length - 3}` : "");
  return he ? `עלול להתנגש עם ${list} (אותם קבצים)` : `May collide with ${list} (same files)`;
}
