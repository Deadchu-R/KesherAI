/**
 * Night lead watchdog (Roee, 14.12): between 23:00 and 08:00, every 2 hours, checks that the lead session is alive
 * (its last tool call was within the interval). If not, wakes it with the night plan and records the event so the
 * morning report shows it. Uses no local model and triggers no approval prompt; only the existing lead-session wake
 * path (Claude Code, owner's subscription) is used.
 */
import { readFile, writeFile } from "node:fs/promises";

/** One recorded night-watchdog event (a dead lead found and woken). */
export interface NightWatchEvent {
  /** When the check ran (ms). */
  at: number;
  /** When the lead was last seen alive before this check (ms), or undefined if never. */
  lastSeen?: number;
  /** Whether the wake succeeded. */
  woke: boolean;
  /** The error message when the wake failed. */
  error?: string;
}

/** What the watchdog needs from the outside. */
export interface NightLeadWatchdogDeps {
  /** The events file (absent: memory only, as in tests). */
  file?: string;
  /** The clock (ms). */
  now?: () => number;
  /** The lead session's last-seen time (ms), or undefined if never. */
  leadLastSeen?: () => number | undefined;
  /** Wakes the lead with the night plan; rejects on failure. */
  wake?: () => Promise<void>;
  /** Posts a line in the lead channel. */
  post?: (text: string) => void;
  /** Tells the owner (phone and PC). */
  notify?: (text: string) => void;
}

/** The hour (inclusive) at which the night window starts. */
export const NIGHT_START_HOUR = 23;
/** The hour (exclusive) at which the night window ends. */
export const NIGHT_END_HOUR = 8;
/** How often the watchdog checks during the night window (ms). */
export const CHECK_INTERVAL_MS = 2 * 60 * 60_000;
/** A lead older than this (ms) at a night check is considered dead. */
export const DEAD_THRESHOLD_MS = CHECK_INTERVAL_MS + 30 * 60_000;

/** Returns true when the given time (ms) falls inside the night window (23:00–08:00 local). */
export function inNightWindow(at: number): boolean {
  const h = new Date(at).getHours();
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR;
}

/** The night lead watchdog: timer, events and the check itself. */
export class NightLeadWatchdog {
  private events: NightWatchEvent[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private saving?: Promise<void>;
  private loaded = false;

  /** @param d - The events file, clock, lead life signs, wake function, channel poster and notifier. */
  constructor(private readonly d: NightLeadWatchdogDeps = {}) {}

  /** Returns the current time from the injected clock or Date.now. */
  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Reads the events file once (a missing or broken file is an empty list). */
  async load(): Promise<this> {
    if (this.d.file && !this.loaded) {
      const raw = JSON.parse(await readFile(this.d.file, "utf8").catch(() => "[]")) as unknown;
      if (Array.isArray(raw)) {
        this.events = raw
          .filter((e): e is NightWatchEvent => !!e && typeof (e as NightWatchEvent).at === "number" && typeof (e as NightWatchEvent).woke === "boolean")
          .slice(-50);
      }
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

  /** Starts the periodic check (every {@link CHECK_INTERVAL_MS}). The timer never keeps the process alive. */
  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Stops the periodic check. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One check: runs only inside the night window; detects a dead lead and wakes it. */
  async tick(): Promise<NightWatchEvent | undefined> {
    const now = this.now();
    if (!inNightWindow(now)) return undefined;
    await this.load();
    const lastSeen = this.d.leadLastSeen?.();
    const alive = lastSeen !== undefined && now - lastSeen < DEAD_THRESHOLD_MS;
    if (alive) return undefined;
    let woke = false;
    let error: string | undefined;
    try {
      if (!this.d.wake) throw new Error("no way to start the lead on this PC");
      await this.d.wake();
      woke = true;
      this.d.post?.("Night watchdog: the lead session was not responding; started it again with the night plan.");
      this.d.notify?.("שיחת הניהול לא הגיבה בלילה — KesherAI הפעיל אותה שוב.");
    } catch (e) {
      error = String((e as Error).message ?? e).slice(0, 160);
      this.d.notify?.(`שיחת הניהול לא הגיבה בלילה ולא הצלחתי להפעיל אותה שוב: ${error}`);
    }
    const ev: NightWatchEvent = { at: now, lastSeen, woke, ...(error ? { error } : {}) };
    this.events = [...this.events, ev].slice(-50);
    this.save();
    return ev;
  }

  /** The recorded events (for the morning report and tests). */
  list(): NightWatchEvent[] {
    return this.events.map((e) => ({ ...e }));
  }
}