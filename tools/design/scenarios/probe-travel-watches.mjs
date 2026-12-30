/* global console */
import { trackSchedule, nextLook } from "../../../packages/core/src/travel/watches.js";

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const HOUR = 3600_000;
const cases = [];
for (const when of ["every 6 hours", "every 1 hour", "every 0 hours", "every 169 hours", "every 6 hrs", "EVERY 3 HOURS", "  every   2 hours  ", "2030-01-01T09:00", "2026-11-27T09:00", "nonsense", "", "daily 09:00", "weekdays 09:00", "weekly mon 18:00", "daily 25:00", "every 6", 42, null, undefined, true, ["every 6 hours"], { when: "every 6 hours" }]) {
  cases.push({ fn: "trackSchedule", in: { when, now: NOW }, out: trackSchedule(when, NOW) });
}
for (const [when, after] of [["every 6 hours", NOW], ["every 1 hour", NOW], ["every 2 hours", NOW - 3 * HOUR], ["nonsense", NOW], ["", NOW]]) {
  cases.push({ fn: "nextLook", in: { when, after }, out: nextLook(when, after) });
}
console.log("cases:", cases.length);
for (const c of cases) console.log(JSON.stringify(c));
