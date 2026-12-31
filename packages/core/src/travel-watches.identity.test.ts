import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { DEFAULT_DROP, DEFAULT_EVERY_HOURS, MAX_CHECKS, MAX_HISTORY, MAX_POLLS_PER_DAY, MAX_SCHEDULED_POLLS_PER_DAY, MAX_WATCHES, dayKey, detectDrop, isDue, nextLook, trackSchedule, watchLabel, type Watch } from "./travel/watches.js";

/** Noon UTC on a day: the same local day in every zone from UTC-11 to UTC+11. */
const noon = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d, 12, 0, 0);
const HOUR = 3600_000;
const NOW = noon(2026, 11, 28);

const flight = { from: "TLV", to: "FCO", depart: "2027-03-12", return: "2027-03-19", adults: 1 };
const oneWay = { from: "TLV", to: "ATH", depart: "2027-03-12", adults: 1 };
const stay = { city: "רומא", checkin: "2027-03-12", checkout: "2027-03-15", guests: 2 };

function watch(over: Partial<Watch> = {}): Watch {
  return { id: "w1", kind: "flight", query: flight as Watch["query"], paused: false, createdAt: NOW - 10 * HOUR, pollsToday: 0, history: [], ...over };
}

function cases(): unknown[] {
  const out: unknown[] = [];
  out.push({ fn: "constants", out: { MAX_WATCHES, MAX_POLLS_PER_DAY, MAX_HISTORY, DEFAULT_EVERY_HOURS, MAX_SCHEDULED_POLLS_PER_DAY, DEFAULT_DROP, MAX_CHECKS } });
  for (const [y, m, d] of [[2026, 11, 28], [2027, 1, 1], [2028, 2, 29], [2026, 12, 31]]) out.push({ fn: "dayKey", in: noon(y, m, d), out: dayKey(noon(y, m, d)) });
  // trackSchedule / nextLook: only zone-free grammar ("every N hours", a one-time date, bad text) so the
  // golden file does not depend on the machine's time zone. The Rust side uses its own ScheduleGrammar trait.
  for (const when of ["every 6 hours", "every 1 hour", "every 0 hours", "every 169 hours", "every 6 hrs", "EVERY 3 HOURS", "  every   2 hours  ", "2030-01-01T09:00", "2026-11-27T09:00", "nonsense", "", "daily 09:00", "weekdays 09:00", "weekly mon 18:00", "daily 25:00", "every 6", 42, null, undefined, true, ["every 6 hours"], { when: "every 6 hours" }]) {
    out.push({ fn: "trackSchedule", in: { when, now: NOW }, out: trackSchedule(when, NOW) });
  }
  for (const [when, after] of [["every 6 hours", NOW], ["every 1 hour", NOW], ["every 2 hours", NOW - 3 * HOUR], ["nonsense", NOW], ["", NOW]] as const) {
    out.push({ fn: "nextLook", in: { when, after }, out: nextLook(when, after) });
  }
  for (const q of [flight, oneWay]) out.push({ fn: "watchLabel", in: { kind: "flight", query: q }, out: watchLabel({ kind: "flight", query: q as Watch["query"] }) });
  out.push({ fn: "watchLabel", in: { kind: "stay", query: stay }, out: watchLabel({ kind: "stay", query: stay as Watch["query"] }) });
  const due: Array<[Partial<Watch>, number, number]> = [
    [{}, NOW, 6],
    [{ paused: true }, NOW, 6],
    [{ expired: true }, NOW, 6],
    [{ query: { ...flight, depart: "2026-11-27" } as Watch["query"] }, NOW, 6],
    [{ query: { ...flight, depart: "2026-11-28" } as Watch["query"] }, NOW, 6],
    [{ kind: "stay", query: stay as Watch["query"] }, NOW, 6],
    [{ kind: "stay", query: { ...stay, checkin: "2026-11-01" } as Watch["query"] }, NOW, 6],
    [{ lastPollAt: NOW - 5 * HOUR }, NOW, 6],
    [{ lastPollAt: NOW - 6 * HOUR }, NOW, 6],
    [{ lastPollAt: NOW - 2 * HOUR }, NOW, 0],
    [{ lastPollAt: NOW - 30 * 60_000 }, NOW, 0.5],
    [{ lastPollAt: NOW - 7 * HOUR, pollDay: dayKey(NOW), pollsToday: MAX_POLLS_PER_DAY }, NOW, 6],
    [{ lastPollAt: NOW - 7 * HOUR, pollDay: dayKey(NOW), pollsToday: MAX_POLLS_PER_DAY - 1 }, NOW, 6],
    [{ lastPollAt: NOW - 7 * HOUR, pollDay: "2026-11-27", pollsToday: 9 }, NOW, 6],
    [{ schedule: "every 6 hours" }, NOW, 6],
    [{ schedule: "every 6 hours", nextAt: NOW }, NOW, 6],
    [{ schedule: "every 6 hours", nextAt: NOW + 1 }, NOW, 6],
    [{ schedule: "every 6 hours", nextAt: NOW - 1, until: "2026-11-27" }, NOW, 6],
    [{ schedule: "every 6 hours", nextAt: NOW - 1, until: "2026-11-28" }, NOW, 6],
    [{ schedule: "every 6 hours", nextAt: NOW - 1, until: "" }, NOW, 6],
    [{ schedule: "daily 09:00", nextAt: NOW - 1, pollDay: dayKey(NOW), pollsToday: MAX_SCHEDULED_POLLS_PER_DAY }, NOW, 6],
    [{ schedule: "daily 09:00", nextAt: NOW - 1, pollDay: dayKey(NOW), pollsToday: MAX_POLLS_PER_DAY }, NOW, 6],
    [{ schedule: "", lastPollAt: NOW - HOUR }, NOW, 6],
  ];
  for (const [over, now, every] of due) {
    const w = watch(over);
    out.push({ fn: "isDue", in: { w, now, every }, out: isDue(w, now, every) });
  }
  const hist = (...p: number[]) => p.map((ils, i) => ({ at: NOW - (p.length - i) * HOUR, ils, who: "Israir 6H" }));
  const drops: Array<[Partial<Watch>, number]> = [
    [{}, 900],
    [{ history: hist(1000) }, 1000],
    [{ history: hist(1000) }, 1100],
    [{ history: hist(1000) }, 950],
    [{ history: hist(1000) }, 919],
    [{ history: hist(1000) }, 920],
    [{ history: hist(5000) }, 4850],
    [{ history: hist(5000) }, 4851],
    [{ history: hist(5000), dropPercent: 5 }, 4850],
    [{ history: hist(5000), dropPercent: 2 }, 4850],
    [{ history: hist(1000, 1200) }, 1100],
    [{ history: hist(1000), lastAlertDay: dayKey(NOW) }, 500],
    [{ history: hist(1000), lastAlertDay: "2026-11-27" }, 500],
    [{ history: hist(1000), maxIls: 990 }, 985],
    [{ history: hist(1000), maxIls: 990, dropPercent: 50 }, 985],
    [{ history: hist(980), maxIls: 990 }, 970],
    [{ maxIls: 1000 }, 900],
    [{ maxIls: 1000, schedule: "every 6 hours" }, 900],
    [{ maxIls: 1000, schedule: "every 6 hours" }, 1000],
    [{ maxIls: 1000, schedule: "every 6 hours" }, 1001],
    [{ maxIls: 1000, schedule: "" }, 900],
    [{ history: hist(1000.5) }, 800.25],
  ];
  for (const [over, ils] of drops) {
    const w = watch(over);
    out.push({ fn: "detectDrop", in: { w, ils, rule: DEFAULT_DROP, now: NOW }, out: detectDrop(w, ils, DEFAULT_DROP, NOW) ?? null });
  }
  const tight = { percent: 1, shekel: 5000 };
  const w = watch({ history: hist(1000) });
  out.push({ fn: "detectDrop", in: { w, ils: 985, rule: tight, now: NOW }, out: detectDrop(w, 985, tight, NOW) ?? null });
  return out;
}

test("travel watches: the cases match the golden file (and write it with KESHER_GOLDEN_WRITE=1)", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_watches", made);
  const golden = readGolden("travel_watches");
  assert.equal(golden.length, made.length);
  made.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i}`));
});
