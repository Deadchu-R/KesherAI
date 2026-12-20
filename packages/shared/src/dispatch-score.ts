/**
 * The task dispatcher's scorer (WORK_LIST "Task dispatcher on the CPU", D1-D2; research r-20261128-06).
 *
 * Two parts, both pure (no I/O), so the PC, the hub and the phone share them:
 * - the run results (D1): one {@link DispatchRunRow} per ended inbox run, summed by {@link summarizeRuns} into one
 *   {@link DispatchStat} per (executor, model, task class);
 * - the scorer (D2): {@link scoreExecutors} ranks the executors that may take a task. The hard rules come first and the
 *   score never overrides them: the quota failover's safety rules ({@link failoverBlock}: security-sensitive or private
 *   tasks only to Antigravity, relay / training checks, no extra cost, no quota or cooling down = out), Claude is never
 *   picked by itself, and a task with "only this executor" keeps its executor. Then UCB1 over each executor's success
 *   rate on that task class, with a prior (a few imagined runs at a middling rate) so a new executor is still tried.
 *
 * Deterministic: no randomness, ties go to the user's fallback order (Settings › Task inbox).
 */
import { EXECUTOR_NAMES, FAILOVER_DEFAULTS, failoverBlock, failoverOrder, noAutoMoveTo, type ExecutorRoom, type FailoverSettings, type FailoverTarget, type FailoverTask } from "./quota-failover.js";
import type { InboxExecutor, InboxKind, InboxRisk, InboxSize, InboxStatus } from "./task-inbox.js";
import { relayHourBand } from "./task-inbox.js";

/** What a task does, finer than its inbox kind: the scorer learns per class. */
export type TaskClass = "research" | "review" | "test" | "docs" | "fix" | "code";

/** The task classes, in the order {@link taskClassOf} tries them. */
export const TASK_CLASSES: readonly TaskClass[] = ["research", "review", "test", "docs", "fix", "code"];

const CLASS_WORDS: ReadonlyArray<[TaskClass, RegExp]> = [
  ["review", /\b(review|audit|scan|inspect)\w*|סקיר|ביקורת|סריק/i],
  ["test", /\b(tests?|testing|spec|coverage)\b|בדיק|טסט/i],
  ["docs", /\b(docs?|documentation|readme|work.?list|research.?log|tsdoc|changelog)\b|תיעוד|מסמך/i],
  ["fix", /\b(fix|bug|broken|crash|error|regression|fails?)\w*|תיקון|תקן|באג|שגיא/i],
];

/**
 * The class of a task, from its fields: a research task is `research`; otherwise the first of review, test, docs, fix
 * whose words appear in its title (then its goal); else `code`. Allowed paths that are all docs make it `docs`.
 *
 * @param t - The task (its kind, title, goal and allowed paths).
 * @returns The class.
 */
export function taskClassOf(t: { kind?: InboxKind; title?: string; goal?: string; allowedPaths?: readonly string[] }): TaskClass {
  if (t.kind === "research") return "research";
  for (const text of [t.title ?? "", t.goal ?? ""]) {
    for (const [cls, re] of CLASS_WORDS) if (re.test(text)) return cls;
  }
  const paths = t.allowedPaths ?? [];
  if (paths.length && paths.every((p) => /^docs\/|\.md$/i.test(p))) return "docs";
  return "code";
}

/** How a run ended, as the store keeps it (`skipped` never ran, so it is not a run). */
export type DispatchRunStatus = Extract<InboxStatus, "done" | "partial" | "failed" | "declined" | "deferred-quota">;

/** The statuses that end a run and get a row. */
export const DISPATCH_RUN_ENDS: readonly DispatchRunStatus[] = ["done", "partial", "failed", "declined", "deferred-quota"];

/** One ended inbox run (one line of the JSONL store). No task text, no file contents, no paths outside the repo. */
export interface DispatchRunRow {
  /** When it ended (ms). */
  at: number;
  /** The task's id. */
  id: string;
  /** Who ran it. */
  executor: Exclude<InboxExecutor, "auto">;
  /** The model it ran on, when known ("" when not). */
  model: string;
  /** The inbox kind. */
  kind: InboxKind;
  /** The finer class ({@link taskClassOf}). */
  cls: TaskClass;
  risk: InboxRisk;
  size?: InboxSize;
  /** It succeeded (status `done`). */
  ok: boolean;
  status: DispatchRunStatus;
  /** For a run that did not succeed: whose side and why (task-failure.ts). */
  side?: import("./task-failure.js").FailureSide;
  code?: import("./task-failure.js").FailureCode;
  /** How long it ran, in minutes (one decimal). */
  minutes: number;
  /** Tokens used, when the executor reported them. */
  tokens?: number;
  /** Cost in US dollars, when known (0 for a flat-rate or free run). */
  costUsd?: number;
  /** Why it did not succeed, short and cleaned (see the store's `cleanFailReason`). */
  why?: string;
}

/** The summary of the runs of one (executor, model, class). */
export interface DispatchStat {
  executor: Exclude<InboxExecutor, "auto">;
  model: string;
  cls: TaskClass;
  runs: number;
  /** Runs that succeeded. */
  ok: number;
  /** Mean minutes per run (one decimal). */
  meanMinutes: number;
  /** When the last run that did not succeed ended (ms), when there was one. */
  lastFailAt?: number;
  /** Its reason, when there was one. */
  lastFailWhy?: string;
}

/**
 * Sums run rows into one stat per (executor, model, class), sorted by executor, class, then model. A quota stop
 * (`deferred-quota`) is not the executor's failure at the task, so it counts in neither `runs` nor `ok`, only in the
 * last failure.
 *
 * @param rows - The rows, in any order.
 * @returns The stats.
 */
export function summarizeRuns(rows: readonly DispatchRunRow[]): DispatchStat[] {
  const by = new Map<string, DispatchStat & { totalMin: number }>();
  for (const r of rows) {
    const key = `${r.executor}\u0000${r.model}\u0000${r.cls}`;
    let s = by.get(key);
    if (!s) by.set(key, (s = { executor: r.executor, model: r.model, cls: r.cls, runs: 0, ok: 0, meanMinutes: 0, totalMin: 0 }));
    if (r.status !== "deferred-quota") {
      s.runs++;
      s.totalMin += r.minutes;
      if (r.ok) s.ok++;
    }
    if (!r.ok && (s.lastFailAt === undefined || r.at >= s.lastFailAt)) {
      s.lastFailAt = r.at;
      if (r.why) s.lastFailWhy = r.why;
      else delete s.lastFailWhy;
    }
  }
  return [...by.values()]
    .map(({ totalMin, ...s }) => ({ ...s, meanMinutes: s.runs ? Math.round((totalMin / s.runs) * 10) / 10 : 0 }))
    .sort((a, b) => a.executor.localeCompare(b.executor) || a.cls.localeCompare(b.cls) || a.model.localeCompare(b.model));
}

/** The scorer's knobs (later Settings › Task inbox › Dispatcher, D6). */
export interface DispatchSettings {
  /** How much to try executors with few runs (UCB1's exploration constant; 0 = only the best rate). Default 0.3:
   * a run costs minutes and quota, so the dispatcher explores gently (a new executor still wins over a 50% one). */
  explore: number;
  /** How many imagined runs the prior adds to every executor (cold start). Default 2. */
  priorRuns: number;
  /** The success rate of those imagined runs. Default 0.5. */
  priorRate: number;
}

/** The defaults. */
export const DISPATCH_DEFAULTS: DispatchSettings = { explore: 0.3, priorRuns: 2, priorRate: 0.5 };

/** The fewest runs an executor needs in the current 3-hour band before its hour rate is blended into the score. */
export const HOUR_RUNS = 5;

/** A line in Hebrew and English. */
export interface DispatchText {
  he: string;
  en: string;
}

/** One executor the task may go to, with its score. */
export interface DispatchPick {
  executor: FailoverTarget | Exclude<InboxExecutor, "auto">;
  /** Higher is better (UCB1 value; a hand-locked executor gets 1). */
  score: number;
  /** Its success rate on this class so far (prior included), 0 to 1. */
  rate: number;
  /** Real runs on this class (all models). */
  runs: number;
  /** The model that did best on this class there, when known. */
  model?: string;
  reason: DispatchText;
}

/** An executor that may not take the task, and why (a hard rule). */
export interface DispatchExcluded {
  executor: Exclude<InboxExecutor, "auto">;
  why: string;
}

/** The scorer's answer: the allowed executors, best first, and the ones a hard rule left out. */
export interface DispatchRanking {
  cls: TaskClass;
  picks: DispatchPick[];
  excluded: DispatchExcluded[];
}

/** The task as the scorer sees it: the failover's view plus its class. */
export type DispatchTask = FailoverTask & { cls: TaskClass };

const CLASS_HE: Readonly<Record<TaskClass, string>> = { research: "מחקר", review: "סקירה", test: "בדיקות", docs: "תיעוד", fix: "תיקון", code: "קוד" };

/** How one executor did in one 3-hour band of the local day (the D2 scorer's hour signal). */
export interface DispatchHourStat {
  executor: FailoverTarget;
  /** Runs in the band (a quota stop counts in neither). */
  runs: number;
  /** Runs in the band that succeeded. */
  ok: number;
}

/**
 * The run rows summed into one {@link DispatchHourStat} per executor for one 3-hour band of the local day (band 0 =
 * 00–03 … band 7 = 21–24), so the scorer can tell that an executor is weak at these hours.
 *
 * @param rows - The run rows ({@link DispatchRunRow}), in any order.
 * @param tzOffsetMinutes - The timezone offset (minutes west of UTC, `Date.getTimezoneOffset()`); default this machine.
 * @param band - Which 3-hour band; default the one the current time is in.
 * @returns The executors with runs in the band, best first.
 */
export function summarizeHourBand(rows: readonly DispatchRunRow[], tzOffsetMinutes = new Date().getTimezoneOffset(), band = relayHourBand(Date.now(), tzOffsetMinutes)): DispatchHourStat[] {
  const by = new Map<FailoverTarget, DispatchHourStat>();
  for (const r of rows) {
    if (r.status === "deferred-quota" || relayHourBand(r.at, tzOffsetMinutes) !== band) continue;
    const s = by.get(r.executor as FailoverTarget) ?? { executor: r.executor as FailoverTarget, runs: 0, ok: 0 };
    s.runs++;
    if (r.ok) s.ok++;
    by.set(s.executor, s);
  }
  return [...by.values()].sort((a, b) => b.runs - a.runs);
}

/**
 * Ranks the executors that may take a task. Hard rules first (never overridden by the score):
 * 1. "only this executor": the task keeps the executor it names, alone (Claude included, since the user chose it);
 * 2. Claude (Claude Code, Claude Opus) is never picked by itself;
 * 3. the quota failover's safety rules ({@link failoverBlock}): security-sensitive or private tasks to nobody (Antigravity is never picked by itself),
 *    the relay and training checks, no extra cost, the local model's and OpenCode Go's size limits, and no quota /
 *    cooling down = out.
 * Then UCB1 over each executor's success rate on the task's class (all its models together):
 * `rate + explore · sqrt(2 · ln(N) / n)`, where `n` is its runs plus the prior's and `N` the sum over the candidates.
 * Ties go to the fallback order.
 *
 * @param t - The task (as for the failover, plus its class).
 * @param stats - The run summary ({@link summarizeRuns}).
 * @param rooms - Each executor's room now (quota, cooldown, relay, training).
 * @param fo - The fallback orders (tie-breaks; default the failover's defaults).
 * @param ds - The scorer's knobs (default {@link DISPATCH_DEFAULTS}).
 * @param hours - How the executors did in the current 3-hour band ({@link summarizeHourBand}); with at least
 *   {@link HOUR_RUNS} runs there, its rate is blended 50/50 with the overall rate (and said in the reason), so an
 *   executor that keeps failing at these hours gets pushed down.
 * @returns The ranking.
 */
export function scoreExecutors(t: DispatchTask, stats: readonly DispatchStat[], rooms: Partial<Record<Exclude<InboxExecutor, "auto">, ExecutorRoom>>, fo: FailoverSettings = FAILOVER_DEFAULTS, ds: Partial<DispatchSettings> = {}, hours: readonly DispatchHourStat[] = []): DispatchRanking {
  const k = { ...DISPATCH_DEFAULTS, ...ds };
  const cls = t.cls;
  if (t.onlyThis && t.executor !== "auto") {
    const ex = t.executor;
    const room = rooms[ex];
    const wait = room && !room.open ? { he: ` (ממתין: ${room.reason ?? "אין מכסה"})`, en: ` (waiting: ${room.reason ?? "no quota"})` } : { he: "", en: "" };
    return { cls, picks: [{ executor: ex, score: 1, rate: 1, runs: 0, reason: { he: `רק ${EXECUTOR_NAMES[ex]}: נבחר ביד${wait.he}`, en: `Only ${EXECUTOR_NAMES[ex]}: picked by hand${wait.en}` } }], excluded: [] };
  }
  const excluded: DispatchExcluded[] = [];
  for (const ex of ["claude", "opus"] as const) excluded.push({ executor: ex, why: "Claude is never picked automatically" });
  const allowed: FailoverTarget[] = [];
  for (const ex of failoverOrder(t, fo)) {
    // Antigravity needs the owner's OK for every run: the scorer never ranks it (only "only this executor" names it).
    const why = noAutoMoveTo(ex) ? "Antigravity needs your OK for every run, so it is never picked automatically" : failoverBlock(t, ex, rooms[ex]);
    if (why) excluded.push({ executor: ex, why });
    else allowed.push(ex);
  }
  // Per executor on this class: real runs and successes (all models), and its best model.
  const agg = new Map<FailoverTarget, { runs: number; ok: number; best?: { model: string; rate: number; runs: number } }>();
  for (const s of stats) {
    if (s.cls !== cls || !allowed.includes(s.executor as FailoverTarget)) continue;
    const a = agg.get(s.executor as FailoverTarget) ?? { runs: 0, ok: 0 };
    a.runs += s.runs;
    a.ok += s.ok;
    const rate = s.runs ? s.ok / s.runs : 0;
    if (s.model && s.runs && (!a.best || rate > a.best.rate || (rate === a.best.rate && s.runs > a.best.runs))) a.best = { model: s.model, rate, runs: s.runs };
    agg.set(s.executor as FailoverTarget, a);
  }
  const n = (ex: FailoverTarget) => (agg.get(ex)?.runs ?? 0) + k.priorRuns;
  const total = allowed.reduce((sum, ex) => sum + n(ex), 0);
  const picks = allowed.map((ex, i): DispatchPick & { order: number } => {
    const a = agg.get(ex) ?? { runs: 0, ok: 0 };
    const ni = n(ex);
    let rate = ni > 0 ? (a.ok + k.priorRate * k.priorRuns) / ni : k.priorRate;
    const hour = hours.find((h) => h.executor === ex);
    const inBand = !!hour && hour.runs >= HOUR_RUNS;
    if (inBand) rate = (rate + hour.ok / hour.runs) / 2;
    const bonus = ni > 0 && total > 1 ? k.explore * Math.sqrt((2 * Math.log(total)) / ni) : k.explore;
    const name = EXECUTOR_NAMES[ex];
    const reason: DispatchText = a.runs
      ? { he: `${name}: ${a.ok}/${a.runs} הצליחו ב${CLASS_HE[cls]}`, en: `${name}: ${a.ok}/${a.runs} succeeded on ${cls}` }
      : { he: `${name}: עוד לא נוסה ב${CLASS_HE[cls]}`, en: `${name}: not tried on ${cls} yet` };
    if (inBand && hour) {
      reason.he += ` · ${name} חלש בשעות האלה (${hour.ok}/${hour.runs})`;
      reason.en += ` · ${name} is weak at these hours (${hour.ok}/${hour.runs})`;
    }
    const left = rooms[ex]?.leftText;
    if (left) {
      reason.he += ` · נשארו ${left.replace(" left", "")}`;
      reason.en += ` · ${left}`;
    }
    return { executor: ex, score: Math.round((rate + bonus) * 1000) / 1000, rate: Math.round(rate * 1000) / 1000, runs: a.runs, ...(a.best ? { model: a.best.model } : {}), reason, order: i };
  });
  picks.sort((a, b) => b.score - a.score || a.order - b.order);
  return { cls, picks: picks.map(({ order: _o, ...p }) => p), excluded };
}
