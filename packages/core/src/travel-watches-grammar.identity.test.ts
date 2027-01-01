/**
 * Golden cases for the Rust port's schedule grammar of travel watches
 * (apps/kesherd/crates/kesher-core/src/travel_watches_grammar.rs): every `when` text of the travel-watches, chat-timers
 * and chat-schedule tests, read and run by `chat-schedule.ts` under Asia/Jerusalem. The TypeScript writes one
 * `JSON.stringify` line per case, and `cargo test` must read and write the same bytes. Made-up data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { useZone } from "../../../tools/identity/zones.mjs";
import { nextRun, parseSchedule, scheduleText, weekendDays } from "./chat-schedule.js";

const WHENS = [
  "every 6 hours", "every 1 hour", "every 0 hours", "every 169 hours", "every 500 hours", "every 6 hrs", "EVERY 3 HOURS",
  "  every   2 hours  ", "every 1 hours", "every 2 hours", "every 3 hours", "every 12 hours", "every 1h", "every 2h",
  "every 6", "every minute", "hourly", "sometimes", "nonsense", "x", "",
  "daily 09:00", "daily 08:30", "daily 10:00", "daily 11:00", "daily 02:30", "daily 01:30", "daily 25:00", "Daily 8:30", " DAILY 8:30 ",
  "weekdays 09:00", "weekdays 02:00", "weekly mon 18:00", "weekly monday 18:00", "weekly Monday 18:00", "weekly sun 20:00",
  "weekly fri 09:00", "weekly friday 24:00", "weekly xyz 10:00", "weekly m 10:00",
  "2030-01-01T09:00", "2030-01-01 09:00", "2030-01-01T09:00Z", "2030-01-01T09:00+02:00", "2030-13-01T09:00", "2030-01-01",
  "2026-11-27T09:00", "2026-11-27T12:00", "2026-11-27 12:00", "2026-12-01T09:00", "2026-12-01 09:00", "2026-11-20T09:00", "2020-01-01T09:00",
  "כל בוקר", "כל יום", "כל יום ב-9",
];

test("travel watch grammar identity cases", () => {
  const previous = process.env.TZ;
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
  try {
    cases.push({ fn: "zone", in: "Asia/Jerusalem", out: useZone("Asia/Jerusalem") });
    const weekend = weekendDays("Asia/Jerusalem");
    const run = (when: string, now: number) => {
      const sc = parseSchedule(when, now);
      add("parse", { when, now }, typeof sc === "string" ? { error: sc } : { when: sc.t === "once" ? null : scheduleText(sc) });
      add("nextRun", { when, now }, typeof sc === "string" ? now + 6 * 3_600_000 : nextRun(sc, now, weekend));
    };
    for (const when of WHENS) run(when, Date.parse("2026-11-27T10:00:00Z"));
    // Midnight, the end of a year, and the nights of both daylight-saving changes (2027-03-26, 2027-10-31).
    for (const now of ["2026-12-31T21:59:00Z", "2026-12-31T22:00:00Z", "2027-03-25T22:00:00Z", "2027-03-26T00:00:00Z", "2027-10-30T21:00:00Z", "2027-10-30T23:30:00Z"]) {
      for (const when of ["daily 01:30", "daily 02:30", "daily 09:00", "weekdays 09:00", "weekly sun 02:30", "every 6 hours"]) run(when, Date.parse(now));
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("travel_watches_grammar", cases);
  } else {
    assert.deepEqual(readGolden("travel_watches_grammar"), JSON.parse(JSON.stringify(cases)));
  }
});
