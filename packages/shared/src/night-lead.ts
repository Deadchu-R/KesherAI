/**
 * The night lead watchdog's rules (found on the night of 13→14.12: the Claude Code session leading the night stopped
 * after 22:32 and nobody noticed; the planned Claude tasks never started, the morning report was not written and 45
 * merge requests waited). Between 23:00 and 08:00, every 2 hours, the watchdog checks that the lead answers: a lead that
 * showed life in the last minutes is alive; otherwise it is asked once (a ping in the lead channel) and, when it does not
 * answer within {@link NIGHT_LEAD.answerMs}, it is woken with the night plan. Every check that finds it silent is kept as
 * an event, and the morning report lists them ({@link nightLeadReport}). Pure: the PC's side is core/night-lead-watchdog.ts.
 */
import { morningDayKey } from "./lead-morning.js";

/** The window, the interval and the limits. */
export const NIGHT_LEAD = {
  /** The night starts at this local hour (23:00). */
  startHour: 23,
  /** And ends at this local hour (08:00, not included). */
  endHour: 8,
  /** A check every 2 hours. */
  checkMs: 2 * 3600_000,
  /** Life seen this recently counts as an answer without asking. */
  freshMs: 15 * 60_000,
  /** How long the lead has to answer the ping before it is woken. */
  answerMs: 15 * 60_000,
  /** Wakes per night at most (then the morning report says it stayed down). */
  maxWakes: 3,
  /** Events kept. */
  maxEvents: 60,
} as const;

/** Whether a time falls in the night window (23:00–08:00, local time). */
export function inNightWindow(ms: number): boolean {
  const h = new Date(ms).getHours();
  return h >= NIGHT_LEAD.startHour || h < NIGHT_LEAD.endHour;
}

/** The night a time belongs to: the evening's day key (01:00 on the 14th is the night of the 13th). */
export function nightKey(ms: number): string {
  return morningDayKey(new Date(ms).getHours() < NIGHT_LEAD.endHour ? ms - NIGHT_LEAD.endHour * 3600_000 - 60_000 : ms);
}

/** What the watchdog remembers between ticks. */
export interface NightLeadState {
  /** When the last 2-hour check ran. */
  lastCheck?: number;
  /** When the lead was pinged and has not answered yet. */
  probeAt?: number;
  /** The night of `wakes`, and wakes made that night. */
  night?: string;
  wakes: number;
}

/** What one tick of the watchdog decided. */
export type NightLeadAction =
  /** Outside 23:00–08:00: nothing to do. */
  | "outside"
  /** Not time for a check yet. */
  | "wait"
  /** The lead answered (recent life, or after the ping). */
  | "alive"
  /** Ask the lead (a ping in its channel) and wait for its answer. */
  | "ping"
  /** The ping was not answered: wake or restart the lead with the night plan. */
  | "wake"
  /** Silent, but this night's wakes are used up (recorded for the morning report). */
  | "cap";

/**
 * One tick (call it every few minutes): whether a check is due and what it found.
 *
 * @param s - The state from the last tick.
 * @param now - The time now (ms).
 * @param lastSeen - When the lead last showed life (an MCP call, a reply, a step of a woken run).
 * @returns The action and the state to keep.
 */
export function nightLeadTick(s: NightLeadState, now: number, lastSeen?: number): { action: NightLeadAction; state: NightLeadState } {
  if (!inNightWindow(now)) return { action: "outside", state: { wakes: 0, ...(s.lastCheck !== undefined ? { lastCheck: s.lastCheck } : {}) } };
  const night = nightKey(now);
  const base: NightLeadState = s.night === night ? { ...s } : { wakes: 0, night, ...(s.lastCheck !== undefined ? { lastCheck: s.lastCheck } : {}) };
  if (base.probeAt !== undefined) {
    if (lastSeen !== undefined && lastSeen >= base.probeAt) {
      const { probeAt: _p, ...rest } = base;
      return { action: "alive", state: rest };
    }
    if (now - base.probeAt < NIGHT_LEAD.answerMs) return { action: "wait", state: base };
    const { probeAt: _p, ...rest } = base;
    if (rest.wakes >= NIGHT_LEAD.maxWakes) return { action: "cap", state: rest };
    return { action: "wake", state: { ...rest, wakes: rest.wakes + 1 } };
  }
  // The first tick of a night always checks; then every 2 hours.
  const firstOfNight = s.night !== night;
  if (!firstOfNight && base.lastCheck !== undefined && now - base.lastCheck < NIGHT_LEAD.checkMs) return { action: "wait", state: base };
  base.lastCheck = now;
  if (lastSeen !== undefined && now - lastSeen < NIGHT_LEAD.freshMs) return { action: "alive", state: base };
  return { action: "ping", state: { ...base, probeAt: now } };
}

/** One thing the watchdog did that the morning report shows. */
export interface NightLeadEvent {
  at: number;
  /** silent: pinged, no answer yet; woken: a wake was started; wake-failed: it could not start; stayed-down: wakes used up. */
  kind: "silent" | "woken" | "wake-failed" | "stayed-down";
  /** When the lead last showed life, if ever. */
  lastSeen?: number;
  /** A short note (why a wake failed). */
  note?: string;
}

const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const KIND_HE: Record<NightLeadEvent["kind"], string> = {
  silent: "שיחת הניהול לא ענתה — נשלחה בדיקה",
  woken: "שיחת הניהול לא ענתה — הועירה מחדש עם תוכנית הלילה",
  "wake-failed": "שיחת הניהול לא ענתה — ההערה נכשלה",
  "stayed-down": "שיחת הניהול נשארה למטה (נגמרו ההערות ללילה)",
};

/**
 * The morning report's section about the night lead (Hebrew, Markdown): one line per event of the night that ended at
 * `now`, or a line that it answered all night. Empty outside a morning (no night to report yet).
 *
 * @param events - The kept events.
 * @param now - The time of the report (ms).
 */
export function nightLeadReport(events: readonly NightLeadEvent[], now: number): string {
  const night = nightKey(inNightWindow(now) ? now : now - 12 * 3600_000);
  const mine = events.filter((e) => nightKey(e.at) === night && inNightWindow(e.at)).filter((e) => e.kind !== "silent");
  const lines = ["## שומר הלילה (שיחת הניהול)"];
  if (!mine.length) lines.push("- שיחת הניהול ענתה בכל הבדיקות.");
  for (const e of mine) lines.push(`- ${hhmm(e.at)} ${KIND_HE[e.kind]}${e.lastSeen ? ` (נראתה לאחרונה ${hhmm(e.lastSeen)})` : ""}${e.note ? ` — ${e.note}` : ""}`);
  return lines.join("\n");
}
