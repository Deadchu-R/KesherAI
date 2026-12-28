/**
 * Night lead watchdog (task r-20261214-07; the night 14→15.12, when the lead ended its turn at 01:04 and nothing started
 * it again): between 23:00 and 08:00, every 2 hours, looks whether a lead that worked has gone silent, and starts it
 * again the way a restart does (lead-session.ts `restart`), so only when the owner turned on `taskInbox.leadAutoResume`.
 * A night on which no lead worked since KesherAI started is left alone. Every wake is kept in a small file.
 */
import { readFile } from "node:fs/promises";
import { EVERY_FILE, leadFirstStep, type HasFile } from "@kesher/shared";
import { fromHe } from "./ui-lang.js";
import { writeFileSafe } from "./replace-file.js";

/** One recorded wake event (for the morning report). */
export interface NightWakeEvent {
  /** When the check ran (ms). */
  at: number;
  /** The lead's last life sign before the wake (ms). */
  lastSeen: number;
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
  /** Whether the owner let KesherAI start the lead by itself (absent: yes, as in tests). */
  enabled?: () => boolean;
  /** Wakes the lead with the given prompt; rejects on failure. */
  wake?: (prompt: string) => Promise<void>;
  /** The files of the project the lead works in (unset: every named document is taken to be there). */
  hasFile?: HasFile;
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

/**
 * The prompt of a lead started again at night: where the plan is and what to check first (the files are named, never
 * pasted: the work list alone is far too long for a prompt).
 *
 * @param lastSeen - The lead's last life sign (ms).
 * @param has - The project's files.
 */
export function nightWakePrompt(lastSeen: number, has: HasFile = EVERY_FILE): string {
  return [
    `You are KesherAI's lead (Claude Code). The previous lead session went silent at ${new Date(lastSeen).toISOString()} during the night; KesherAI started you to carry on.`,
    leadFirstStep(has, "night plan"),
    "2. Check what already finished (git log, the task inbox: kesher_tasks) and carry on from the next open item; do not redo finished items.",
    "3. Do nothing that needs an approval prompt; skip such steps and list them for the morning report. If nothing is open, post one line with kesher_lead_reply and stop.",
  ].join("\n");
}

/** The night lead watchdog: timer, events and one check. */
export class NightLeadWatchdog {
  private events: NightWakeEvent[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private saving?: Promise<void>;
  private loaded = false;

  /** Creates the watchdog from its file, clock, life sign, switch, wake function and notifier. */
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
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeFileSafe(file, body).catch(() => undefined));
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
   * One check: runs only inside the night window. When a lead that worked is silent for too long, starts it again
   * and records the event.
   *
   * @returns The event recorded, or undefined when nothing happened.
   */
  async tick(): Promise<NightWakeEvent | undefined> {
    const now = this.now();
    if (!inNightWindow(new Date(now)) || this.d.enabled?.() === false) return undefined;
    const lastSeen = this.d.lastSeen?.();
    // No lead worked since KesherAI started: nothing to carry on (a lead cut off by a restart has its own resume note).
    if (lastSeen === undefined || now - lastSeen < DEAD_AFTER_MS) return undefined;
    await this.load();
    const reason = `silent for ${Math.round((now - lastSeen) / 60_000)} min`;
    let ok = false;
    let error: string | undefined;
    try {
      if (!this.d.wake) throw new Error("no way to wake the lead on this PC");
      await this.d.wake(nightWakePrompt(lastSeen, this.d.hasFile));
      ok = true;
      this.d.notify?.(fromHe("שיחת הניהול נעצרה בלילה — KesherAI הפעיל אותה שוב עם תוכנית הלילה.", "The lead chat stopped in the night: KesherAI started it again with the night plan."));
    } catch (e) {
      error = String((e as Error).message ?? e).slice(0, 200);
      this.d.notify?.(fromHe(`לא הצלחתי להפעיל את שיחת הניהול בלילה: ${error}`, `Could not start the lead chat in the night: ${error}`));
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
