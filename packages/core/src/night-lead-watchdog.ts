/**
 * Night lead watchdog (shared/night-lead-watchdog.ts; 14.12): between 23:00 and 08:00, every 2 hours, checks that
 * the lead session is alive (its last MCP tool call is recent enough). When it is not, wakes the lead with the night
 * plan from docs/HANDOFF.md / WORK_LIST and records the event so the morning report shows it. Does not use local
 * models outside the night window and never triggers approval prompts.
 */
import { readFile, writeFile } from "node:fs/promises";

/** One recorded wake event (for the morning report). */
export interface NightWakeEvent {
  /** When the check ran (ms). */
  at: number;
  /** The lead's last life sign before the wake (ms), if any. */
  lastSeen?: number;
  /** Why the lead was considered dead. */
  reason: string;
  /** Whether the wake succeeded. */
  ok: boolean;
  /** The error message when `ok` is false. */
  error?: string;
}

/** What the watchdog needs from its host. */
export interface NightLeadWatchdogDeps {
  /** The events file (absent: memory only, as in tests). */
  file?: string;
  /** The clock (ms). */
  now?: () => number;
  /** The lead's last life sign (ms), if any. */
  lastSeen?: () => number | undefined;
  /** Reads the night plan (HANDOFF + WORK_LIST); returns empty when unavailable. */
  readPlan?: () => Promise<string>;
  /** Wakes the lead with the given prompt; rejects on failure. */
  wake?: (prompt: string) => Promise<void>;
  /** Tells the owner (phone and PC) about a wake attempt. */
  notify?: (text: string) => void;
  /** The check interval in ms (default 2 hours). */
  intervalMs?: number;
}

/** The night window: 23:00–08:00 local time. */
const NIGHT_START_HOUR = 23;
const NIGHT_END_HOUR = 8;
/** A lead is considered dead when silent for longer than this (90 minutes). */
const DEAD_AFTER_MS = 90 * 60_000;
/** Default check interval: 2 hours. */
const DEFAULT_INTERVAL_MS = 2 * 60 * 60_000;

/**
 * Whether the given time falls inside the night window (23:00–08:00 local).
 *
 * @param d - The date to check.
 */
export function inNightWindow(d: Date): boolean {
  const h = d.getHours();
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR;
}

/** Builds the wake prompt from the night plan. */
export function buildWakePrompt(plan: string): string {
  const trimmed = plan.trim();
  if (!trimmed) return "Night watchdog: the lead session stopped overnight. Resume the night plan from docs/HANDOFF.md and docs/WORK_LIST.md.";
  return `Night watchdog: the lead session stopped overnight. Resume with this plan:\n\n${trimmed}`;
}

/** The night lead watchdog: timer, events and one check. */
export class NightLeadWatchdog {
  private events: NightWakeEvent[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private saving?: Promise<void>;
  private loaded = false;

  /** Creates the watchdog with optional file, clock, lead checker, plan reader, wake function and notifier. */
  constructor(private readonly d: NightLeadWatchdogDeps = {}) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private interval(): number {
    return this.d.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  /** Reads the events file once (a missing or broken file is an empty list). */
  async load(): Promise<this> {
    if (!this.d.file || this.loaded) return this;
    const raw = JSON.parse(await readFile(this.d.file, "utf8").catch(() => "[]")) as unknown;
    if (Array.isArray(raw)) {
      this.events = raw
        .filter((e): e is NightWakeEvent => !!e && typeof (e as NightWakeEvent).at === "number")
        .slice(-50);
    }
    this.loaded = true;
    return this;
  }

  /** Writes the events to disk (fire-and-forget; errors are swallowed). */
  private save(): void {
    const file = this.d.file;
    if (!file) return;
    const body = JSON.stringify(this.events);
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeFile(file, body).catch(() => undefined));
  }

  /** Starts the periodic check. The timer never keeps the process alive. */
  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), this.interval());
    this.timer.unref?.();
  }

  /** Stops the periodic check. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * One check: runs only inside the night window. When the lead is silent for too long, wakes it with the night plan
   * and records the event.
   *
   * @returns The event recorded, or undefined when nothing happened.
   */
  async tick(): Promise<NightWakeEvent | undefined> {
    const now = this.now();
    if (!inNightWindow(new Date(now))) return undefined;
    await this.load();
    const lastSeen = this.d.lastSeen?.();
    const silentFor = lastSeen ? now - lastSeen : Infinity;
    if (silentFor < DEAD_AFTER_MS) return undefined;
    const reason = lastSeen ? `silent for ${Math.round(silentFor / 60_000)} min` : "no life sign since start";
    let ok = false;
    let error: string | undefined;
    try {
      const plan = (await this.d.readPlan?.()) ?? "";
      if (!this.d.wake) throw new Error("no way to wake the lead on this PC");
      await this.d.wake(buildWakePrompt(plan));
      ok = true;
      this.d.notify?.("שיחת הניהול נעצרה בלילה — KesherAI הפעיל אותה שוב עם תוכנית הלילה.");
    } catch (e) {
      error = String((e as Error).message ?? e).slice(0, 200);
      this.d.notify?.(`לא הצלחתי להפעיל את שיחת הניהול בלילה: ${error}`);
    }
    const ev: NightWakeEvent = { at: now, lastSeen, reason, ok, ...(error ? { error } : {}) };
    this.events.push(ev);
    if (this.events.length > 50) this.events = this.events.slice(-50);
    this.save();
    return ev;
  }

  /** The recorded events (for the morning report and tests). */
  list(): NightWakeEvent[] {
    return this.events.map((e) => ({ ...e }));
  }
}