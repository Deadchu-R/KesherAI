/**
 * The one-off "local self-work outside its hours" (r-20261219-38, the connector's `kesher_self_hours`): tasks on this
 * PC's own model may start outside the owner's autonomous work hours until a set time (a clock time or hours, 12 at
 * most), then the hours apply again by themselves. It never changes the hours themselves (only the owner does, in
 * Settings › Task inbox), and it reaches the PC only through the connector's opt-in like every other kesher_* write.
 */
import { isInSchedule, normalizeSchedule } from "@kesher/shared";
import { hhmm, quickLargeEnd } from "./quick-ask.js";

/** The task inbox settings this switch reads and writes. */
export interface SelfHoursSettings {
  autonomousHours?: unknown;
  localOpenUntil?: number | undefined;
}

/**
 * Shows, opens or ends the one-off.
 *
 * @param settings - The live task inbox settings (`localOpenUntil` is written here).
 * @param save - Persists the settings after a change.
 * @param action - status, on (needs `end`) or off.
 * @param end - The end: a PC clock time ("HH:MM") or a number of hours.
 * @param now - The clock (ms; tests).
 * @returns The state in words, or why it could not be changed.
 */
export async function changeSelfHours(settings: SelfHoursSettings, save: () => Promise<void>, action: "status" | "on" | "off", end?: { until?: string; hours?: number }, now: number = Date.now()): Promise<{ ok: boolean; text: string }> {
  const sched = normalizeSchedule(settings.autonomousHours);
  const hoursOn = !!sched?.enabled;
  const open = (settings.localOpenUntil ?? 0) > now;
  const inHours = !hoursOn || isInSchedule(settings.autonomousHours, now);
  if (action === "off") {
    if (settings.localOpenUntil === undefined) return { ok: true, text: "It was already off." + (hoursOn ? (inHours ? " Inside the autonomous hours now." : " Outside the autonomous hours now: local self-work waits.") : "") };
    delete settings.localOpenUntil;
    await save();
    return { ok: true, text: open ? `Turned off.${inHours ? "" : " Outside the autonomous hours now: local tasks that run go back to the queue at the next check."}` : "Turned off (it had already ended)." };
  }
  if (action === "on") {
    // With the hours off local self-work may run at any time already: nothing to open, nothing saved.
    if (!hoursOn) return { ok: true, text: "The autonomous work hours are off on this PC, so local self-work may already start at any time; nothing was changed." };
    const until = quickLargeEnd(new Date(now), end ?? {});
    if (typeof until !== "number") return { ok: false, text: until.error };
    settings.localOpenUntil = until;
    await save();
    return { ok: true, text: `On: local self-work may start outside the autonomous hours until ${hhmm(until)} (PC time); then the hours apply again by themselves.` };
  }
  if (!hoursOn) return { ok: true, text: "The autonomous work hours are off: local self-work may start at any time." };
  if (open) return { ok: true, text: `On until ${hhmm(settings.localOpenUntil!)} (PC time); then the autonomous hours apply again.` };
  return { ok: true, text: inHours ? "Off. Inside the autonomous hours now: local self-work may start." : "Off. Outside the autonomous hours now: local self-work waits for them." };
}
