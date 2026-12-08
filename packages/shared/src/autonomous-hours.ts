/**
 * "Autonomous work hours" (Settings > Task inbox): the things KesherAI does by itself on the PC (the task inbox runners,
 * the research loop, self-release, self-work restarts) may start only inside a daily window, by the PC's local clock.
 * A task the user starts by hand (Run, Add to queue) is always allowed. Off by default.
 */

/** The setting: `from` and `to` are local `HH:MM`; the window may cross midnight (23:00 to 08:00). */
export interface AutonomousHours {
  enabled: boolean;
  from: string;
  to: string;
}

/** The default: off, and the window the owner uses when it is turned on. */
export const AUTONOMOUS_HOURS_DEFAULTS: AutonomousHours = { enabled: false, from: "23:00", to: "08:00" };

/** The note a task shows while it waits for the window (Hebrew and English). */
export const WINDOW_NOTE = "Waiting for the night window. / ממתין לחלון הלילה.";

/**
 * Minutes since midnight of an `HH:MM` text.
 *
 * @param hhmm - The text (`00:00` to `23:59`).
 * @returns The minutes, or undefined when the text is not a valid time.
 */
export function minutesOfDay(hhmm: unknown): number | undefined {
  const m = typeof hhmm === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

/**
 * Whether autonomous work may start now. Disabled (or no setting): always. Enabled: from `from` (included) up to `to`
 * (not included), crossing midnight when `to` is before `from`; `from` equal to `to` is the whole day. A setting that
 * is not valid counts as disabled (the API refuses it, so this is only a safe fallback).
 *
 * @param now - The clock (the PC's local time is read from it; inject it in tests).
 * @param cfg - The setting.
 * @returns True when inside the window.
 */
export function inAutonomousWindow(now: Date | number, cfg?: Partial<AutonomousHours>): boolean {
  if (!cfg?.enabled) return true;
  const from = minutesOfDay(cfg.from);
  const to = minutesOfDay(cfg.to);
  if (from === undefined || to === undefined || from === to) return true;
  const d = new Date(now);
  const at = d.getHours() * 60 + d.getMinutes();
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/**
 * Checks the setting sent to the API and merges it over the current one (only the three known fields; nothing else passes).
 *
 * @param input - The request's `autonomousHours` value.
 * @param cur - The current setting.
 * @returns The new setting.
 * @throws When a field has the wrong type or is not an `HH:MM` time.
 */
export function cleanAutonomousHours(input: unknown, cur?: Partial<AutonomousHours>): AutonomousHours {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("autonomousHours must be an object.");
  const o = input as Record<string, unknown>;
  const out = { ...AUTONOMOUS_HOURS_DEFAULTS, ...cur };
  if (o.enabled !== undefined) {
    if (typeof o.enabled !== "boolean") throw new Error("autonomousHours.enabled must be true or false.");
    out.enabled = o.enabled;
  }
  for (const k of ["from", "to"] as const) {
    if (o[k] === undefined) continue;
    if (minutesOfDay(o[k]) === undefined) throw new Error(`autonomousHours.${k} must be a time like 23:00.`);
    out[k] = o[k] as string;
  }
  return { enabled: out.enabled, from: out.from, to: out.to };
}
