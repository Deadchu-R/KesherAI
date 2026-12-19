/**
 * Continuous work mode's keeper (task r-20261219-36; the plan is shared work-mode.ts): every 2 minutes while the mode
 * is on, keeps the target number of agents working: wakes lanes with their own waiting work, moves the next waiting
 * tasks to idle lanes, renews a lane that stayed idle with work waiting (a line that died), and turns the mode off at
 * its end time (what runs finishes; nothing new starts). It never stops a running task and never starts Antigravity.
 */
import { cleanWorkMode, lanesToRenew, nextClockTime, planWorkFill, WORK_MODE_EXECUTORS, WORK_MODE_MAX_AGENTS, workModeState, type WorkCandidate, type WorkLane, type WorkModeExecutor, type WorkModeSettings, type WorkPlan } from "@kesher/shared";

/** One thing the keeper did (newest last, at most 50; for the settings card and the chat). */
export interface WorkModeEvent {
  at: number;
  kind: "move" | "renew" | "end" | "error";
  text: string;
}

/** What the keeper needs from its host. */
export interface WorkModeKeeperDeps {
  /** The saved settings (config `taskInbox.workMode`). */
  settings: () => WorkModeSettings | undefined;
  /** Turns the mode off and saves (at its end time). */
  turnOff: () => Promise<void>;
  /** The runner's look: lanes, waiting tasks in line order, and the move check. */
  snapshot: () => Promise<{ lanes: WorkLane[]; candidates: WorkCandidate[]; fits: (id: string, to: WorkModeExecutor) => boolean }>;
  /** Moves a waiting task to another executor (the runner's reassign; it checks the safety rules again). */
  move: (id: string, to: WorkModeExecutor) => Promise<void>;
  /** Wakes every executor's line. */
  wake: () => void;
  /** Tells the owner (phone and PC). */
  notify?: (text: string) => void;
  /** The clock (ms). */
  now?: () => number;
  /** The look interval (default 2 minutes). */
  intervalMs?: number;
}

/** The keeper's state for the settings card, the chat and the connector. */
export interface WorkModeStatus {
  settings: ReturnType<typeof cleanWorkMode>;
  state: WorkPlan["state"];
  /** The last look's plan (absent before the first look). */
  last?: Pick<WorkPlan, "target" | "running" | "unfilled"> & { at: number };
  events: WorkModeEvent[];
}

/** Keeps the target number of agents working until the end time. */
export class WorkModeKeeper {
  private timer?: ReturnType<typeof setInterval>;
  private events: WorkModeEvent[] = [];
  private idleBefore = new Set<string>();
  private last?: WorkModeStatus["last"];
  private busy = false;

  /** @param d - The host's settings, runner look, move, wake and notifier. */
  constructor(private readonly d: WorkModeKeeperDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private note(kind: WorkModeEvent["kind"], text: string): void {
    this.events = [...this.events, { at: this.now(), kind, text }].slice(-50);
  }

  /** Starts the periodic look. The timer never keeps the process alive. */
  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), this.d.intervalMs ?? 120_000);
    this.timer.unref?.();
  }

  /** Stops the periodic look. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * One look: nothing while the mode is off; at the end time turns it off and says so; else moves and wakes by the plan.
   *
   * @returns The plan of this look (undefined while another look runs).
   */
  async tick(): Promise<WorkPlan | undefined> {
    if (this.busy) return undefined;
    this.busy = true;
    try {
      const s = this.d.settings();
      const state = workModeState(s, this.now());
      if (state === "off") {
        this.idleBefore.clear();
        return { state, target: cleanWorkMode(s).agents, running: 0, wake: [], moves: [], unfilled: 0 };
      }
      if (state === "ended") {
        await this.d.turnOff();
        this.idleBefore.clear();
        this.note("end", "Work mode ended at its end time; running tasks finish, nothing new starts.");
        this.d.notify?.("מצב עבודה רציפה הסתיים בשעה שנקבעה: משימות שרצות יסתיימו, חדשות לא יתחילו. / Work mode ended.");
        return { state, target: cleanWorkMode(s).agents, running: 0, wake: [], moves: [], unfilled: 0 };
      }
      const snap = await this.d.snapshot();
      const plan = planWorkFill({ settings: s, now: this.now(), lanes: snap.lanes, candidates: snap.candidates, fits: snap.fits });
      for (const m of plan.moves) {
        try {
          await this.d.move(m.id, m.to);
          this.note("move", `${m.id}: ${m.from} → ${m.to} (an idle lane)`);
        } catch (e) {
          this.note("error", `${m.id} → ${m.to}: ${String((e as Error).message ?? e).slice(0, 160)}`);
        }
      }
      const mine = snap.lanes.filter((l) => cleanWorkMode(s).executors.includes(l.executor));
      const r = lanesToRenew(this.idleBefore, mine);
      this.idleBefore = r.idle;
      for (const ex of r.renew) this.note("renew", `${ex}: idle with work waiting at two looks; its line was woken again`);
      if (plan.wake.length || plan.moves.length || r.renew.length) this.d.wake();
      this.last = { at: this.now(), target: plan.target, running: plan.running, unfilled: plan.unfilled };
      return plan;
    } finally {
      this.busy = false;
    }
  }

  /** The state now (for the settings card, the chat tool and tests). */
  status(): WorkModeStatus {
    const s = this.d.settings();
    return { settings: cleanWorkMode(s), state: workModeState(s, this.now()), ...(this.last ? { last: { ...this.last } } : {}), events: this.events.map((e) => ({ ...e })) };
  }
}

/**
 * A change from the settings card, the phone or the chat, checked: `on` (true/false), `agents` (1-12), `until`
 * ("HH:MM" = the next such time, a time in ms, or null/"" = no end), `executors` (known ones only). Turning it on
 * without an end keeps the saved end only while it is still ahead.
 *
 * @param cur - The saved settings.
 * @param b - The change.
 * @param now - The clock (ms).
 * @returns The new settings.
 * @throws Error with the reason when a value is not allowed.
 */
export function applyWorkModeChange(cur: WorkModeSettings | undefined, b: Record<string, unknown>, now: number): WorkModeSettings {
  const next: WorkModeSettings = { ...cur };
  if (b.on !== undefined) {
    if (typeof b.on !== "boolean") throw new Error("on must be true or false.");
    next.on = b.on;
  }
  if (b.agents !== undefined) {
    const n = Number(b.agents);
    if (!Number.isInteger(n) || n < 1 || n > WORK_MODE_MAX_AGENTS) throw new Error(`agents must be 1–${WORK_MODE_MAX_AGENTS}.`);
    next.agents = n;
  }
  if (b.until !== undefined) {
    if (b.until === null || b.until === "") delete next.until;
    else {
      const ms = typeof b.until === "string" ? nextClockTime(b.until, now) : typeof b.until === "number" && b.until > now ? b.until : undefined;
      if (!ms) throw new Error('until must be a time like "15:00" (or empty for no end).');
      next.until = ms;
    }
  }
  if (b.executors !== undefined) {
    if (!Array.isArray(b.executors) || !b.executors.length || b.executors.some((x) => !(WORK_MODE_EXECUTORS as readonly unknown[]).includes(x))) throw new Error(`executors must be some of: ${WORK_MODE_EXECUTORS.join(", ")}.`);
    next.executors = [...new Set(b.executors as WorkModeExecutor[])];
  }
  // An end that already passed does not turn a new start off at once.
  if (b.on === true && b.until === undefined && next.until !== undefined && next.until <= now) delete next.until;
  return next;
}

/**
 * The work mode status for the routes (off and empty when the keeper is not running, e.g. in a worker).
 *
 * @param s - The services (its `workMode` and the saved settings).
 */
export function workModeStatus(s: { workMode?: WorkModeKeeper; config: { taskInbox: { workMode?: WorkModeSettings } } }): WorkModeStatus {
  return s.workMode?.status() ?? { settings: cleanWorkMode(s.config.taskInbox.workMode), state: "off", events: [] };
}