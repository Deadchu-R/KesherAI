/**
 * "Autonomous work hours" (Settings > Task inbox): the hours of the models that run on this computer (GPU or CPU). By
 * themselves they may start only inside the weekly schedule (schedule.ts: rows of days and hours), by the PC's local
 * clock (see {@link heldByHours}); cloud executors, the work feeder and the research loop start at any hour. Opening
 * PRs, merging and self-release follow the hours too. A task the user starts by hand (Run, Add to queue) is always
 * allowed. Off by default. The old setting (one daily window `{ enabled, from, to }`) is still read and becomes one row for all days.
 */
import { cleanSchedule, defaultSchedule, isInSchedule, normalizeSchedule } from "./schedule.js";
/** The default: off, and the nightly row the owner uses when it is turned on. */
export const AUTONOMOUS_HOURS_DEFAULTS = defaultSchedule();
/** The note a task shows while it waits for the window (Hebrew and English). */
export const WINDOW_NOTE = "Waiting for the night window. / ממתין לחלון הלילה.";
/**
 * Whether autonomous work may start now: the one shared check ({@link isInSchedule}); off or absent means always.
 *
 * @param now - The clock (the PC's local time is read from it; inject it in tests).
 * @param cfg - The setting, in either stored shape.
 * @returns True when inside the schedule.
 */
export function inAutonomousWindow(now, cfg) {
    return isInSchedule(cfg, now);
}
/**
 * The one place that decides whether work waits for the hours: only work computed on this computer does.
 *
 * @param executor - Who computes it: "local" is a model on this computer (GPU or CPU); any other name is a cloud
 *   service, which never waits.
 * @param now - The clock.
 * @param cfg - The setting, in either stored shape.
 * @returns True when it must not start by itself now.
 */
export function heldByHours(executor, now, cfg) {
    return executor === "local" && !inAutonomousWindow(now, cfg);
}
/**
 * Checks the setting sent to the API and merges it over the current one (see {@link cleanSchedule}).
 *
 * @param input - The request's `autonomousHours` value.
 * @param cur - The current setting (either shape).
 * @returns The new setting, always in the weekly shape.
 * @throws When a field has the wrong type or is not valid.
 */
export function cleanAutonomousHours(input, cur) {
    return cleanSchedule(input, cur);
}
/** The setting as the weekly schedule (the stored old shape is migrated); the default when nothing is stored. */
export function autonomousScheduleOf(cfg) {
    return normalizeSchedule(cfg) ?? defaultSchedule();
}
