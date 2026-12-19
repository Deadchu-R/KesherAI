/**
 * Continuous work mode (task r-20261219-36; Roee 19.12: "run N agents until 15:00, when one ends take the next at
 * once"): the owner sets how many agents should work at once and until when. While it is on, KesherAI keeps that many
 * lanes busy: an idle lane with its own waiting work is woken, an idle lane with none gets the next waiting task (in
 * category order) from an executor that cannot take it now, and a lane that stays idle while work waits is renewed.
 * At the end time no new task starts; what runs finishes. Running tasks are never stopped here.
 *
 * This file is the pure part (the plan of one look); the runner does the moves and wakes (work-mode-keeper.ts in core).
 */

/** The executors work mode may fill (each starts by itself; Antigravity and the local model never: a tap / the night). */
export const WORK_MODE_EXECUTORS = ["ghostcli", "opencode", "gemini-code", "codex", "claude"] as const;

/** One executor work mode may fill. */
export type WorkModeExecutor = (typeof WORK_MODE_EXECUTORS)[number];

/** The default executors: the flat-rate and free ones (Claude Code and Codex only when the owner adds them). */
export const WORK_MODE_DEFAULT_EXECUTORS: readonly WorkModeExecutor[] = ["ghostcli", "opencode", "gemini-code"];

/** The most agents work mode keeps busy at once. */
export const WORK_MODE_MAX_AGENTS = 12;

/** The saved settings (config `taskInbox.workMode`). */
export interface WorkModeSettings {
  /** On (until `until`, then it turns itself off). */
  on?: boolean;
  /** How many agents should work at once (1–12; absent: 3). */
  agents?: number;
  /** When it ends (ms since epoch); absent: it runs until turned off. */
  until?: number;
  /** The executors it may fill (absent: {@link WORK_MODE_DEFAULT_EXECUTORS}). */
  executors?: WorkModeExecutor[];
}

/** One executor's lanes now, as the runner sees them. */
export interface WorkLane {
  executor: WorkModeExecutor;
  /** It can take a task now (on, connected, quota left, not cooling down). */
  open: boolean;
  /** How many tasks it may run at once. */
  lanes: number;
  /** How many of its tasks run now. */
  running: number;
  /** How many of its own tasks wait and could start now. */
  waiting: number;
}

/** A waiting task work mode may move to a free lane. */
export interface WorkCandidate {
  id: string;
  /** Its executor now (any executor, also one work mode does not fill, e.g. Antigravity). */
  runBy: string;
  /** "Only this executor": never moved. */
  onlyThis?: boolean;
}

/** One look's plan. */
export interface WorkPlan {
  /** off, on, or ended (past its end time: turn it off). */
  state: "off" | "on" | "ended";
  /** The target number of agents. */
  target: number;
  /** The agents working now (on the executors it fills). */
  running: number;
  /** Executors to wake (their own waiting work fits a free lane). */
  wake: WorkModeExecutor[];
  /** Tasks to move to a free lane: id, from, to. */
  moves: Array<{ id: string; from: string; to: WorkModeExecutor }>;
  /** Free lanes nothing could fill (no task fits). */
  unfilled: number;
}

/**
 * The settings cleaned: agents 1–12 (default 3), executors known and each once (default the free/flat-rate ones).
 *
 * @param s - What was saved (anything).
 */
export function cleanWorkMode(s: unknown): Required<Pick<WorkModeSettings, "on" | "agents" | "executors">> & Pick<WorkModeSettings, "until"> {
  const v = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
  const n = Math.round(Number(v.agents ?? 3));
  const agents = Number.isFinite(n) ? Math.min(WORK_MODE_MAX_AGENTS, Math.max(1, n)) : 3;
  const ex = Array.isArray(v.executors) ? [...new Set(v.executors.filter((x): x is WorkModeExecutor => (WORK_MODE_EXECUTORS as readonly unknown[]).includes(x)))] : [];
  const until = typeof v.until === "number" && Number.isFinite(v.until) && v.until > 0 ? v.until : undefined;
  return { on: v.on === true, agents, executors: ex.length ? ex : [...WORK_MODE_DEFAULT_EXECUTORS], ...(until ? { until } : {}) };
}

/**
 * Whether work mode is off, on, or past its end time.
 *
 * @param s - The settings.
 * @param now - The clock (ms).
 */
export function workModeState(s: WorkModeSettings | undefined, now: number): WorkPlan["state"] {
  if (!s?.on) return "off";
  return s.until !== undefined && now >= s.until ? "ended" : "on";
}

/**
 * The next time a clock time comes (today if it is still ahead, else tomorrow), for "until 15:00".
 *
 * @param hhmm - "HH:MM" (24 h).
 * @param now - The clock (ms).
 * @returns The time (ms), or undefined for a bad value.
 */
export function nextClockTime(hhmm: string, now: number): number | undefined {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return undefined;
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * One look of work mode: which executors to wake and which waiting tasks to move so that `agents` lanes work.
 * Running tasks are never touched; a task moves only to an open executor with a free lane that `fits` allows (the
 * runner's safety rules: relay, training, size, private data), at most enough moves to reach the target.
 *
 * @param p.settings - The work mode settings.
 * @param p.now - The clock (ms).
 * @param p.lanes - Each executor's lanes now (only the ones work mode fills count).
 * @param p.candidates - Waiting tasks in the order they should start (category order first).
 * @param p.fits - Whether a task may go to an executor (the runner's rules).
 */
export function planWorkFill(p: {
  settings: WorkModeSettings | undefined;
  now: number;
  lanes: readonly WorkLane[];
  candidates: readonly WorkCandidate[];
  fits: (id: string, to: WorkModeExecutor) => boolean;
}): WorkPlan {
  const s = cleanWorkMode(p.settings);
  const state = workModeState(p.settings, p.now);
  const mine = p.lanes.filter((l) => s.executors.includes(l.executor));
  const running = mine.reduce((a, l) => a + l.running, 0);
  const empty: WorkPlan = { state, target: s.agents, running, wake: [], moves: [], unfilled: 0 };
  if (state !== "on") return empty;
  let need = Math.max(0, s.agents - running);
  const free = new Map<WorkModeExecutor, number>();
  const wake: WorkModeExecutor[] = [];
  // 1. Lanes with their own waiting work: wake them (their pump starts it).
  for (const l of mine) {
    const room = l.open ? Math.max(0, l.lanes - l.running) : 0;
    const own = Math.min(room, l.waiting, need);
    if (own > 0) {
      wake.push(l.executor);
      need -= own;
    }
    free.set(l.executor, room - Math.min(room, l.waiting));
  }
  // 2. Lanes still free: the next waiting tasks of executors that cannot start them now (closed, full, or not filled).
  const moves: WorkPlan["moves"] = [];
  const byEx = new Map(p.lanes.map((l) => [l.executor as string, l]));
  // A task waits behind its own executor's free lanes: those lanes already take the first ones of its line.
  const ownTaken = new Map<string, number>();
  for (const t of p.candidates) {
    if (need <= 0) break;
    if (t.onlyThis) continue;
    const own = byEx.get(t.runBy);
    if (own && own.open && s.executors.includes(own.executor)) {
      const room = Math.max(0, own.lanes - own.running);
      const taken = ownTaken.get(t.runBy) ?? 0;
      ownTaken.set(t.runBy, taken + 1);
      if (taken < room) continue;
    }
    const to = s.executors.find((ex) => ex !== t.runBy && (free.get(ex) ?? 0) > 0 && p.fits(t.id, ex));
    if (!to) continue;
    moves.push({ id: t.id, from: t.runBy, to });
    free.set(to, (free.get(to) ?? 0) - 1);
    need -= 1;
  }
  return { state, target: s.agents, running, wake, moves, unfilled: Math.min(need, [...free.values()].reduce((a, n) => a + n, 0)) };
}

/**
 * The lanes to renew: an open executor with a free lane and its own waiting work that was in the same state at the
 * look before (its pump did not take the work: a loop that died or stalled). The runner wakes it again and writes it down.
 *
 * @param before - The executors idle-with-work at the look before.
 * @param lanes - The lanes now.
 * @returns The executors idle-with-work now (`idle`) and those that were already so before (`renew`).
 */
export function lanesToRenew(before: ReadonlySet<string>, lanes: readonly WorkLane[]): { idle: Set<string>; renew: WorkModeExecutor[] } {
  const idle = new Set(lanes.filter((l) => l.open && l.running < l.lanes && l.waiting > 0).map((l) => l.executor as string));
  return { idle, renew: lanes.filter((l) => idle.has(l.executor) && before.has(l.executor)).map((l) => l.executor) };
}
