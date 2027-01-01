import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error The shared fixture helper is plain JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/**
 * The clock cases for the Rust port (chat_timers_clock.rs): the same instants the TypeScript timers see, under a
 * fixed zone (Asia/Jerusalem), so the Rust test can replay them without a date library. `TZ` is set inside the
 * process (Node on Windows ignores the environment variable), and `toLocaleString` is pinned to `en-US` the way
 * chat-timers.identity.test.ts does, so the weekday and AM/PM texts match byte for byte.
 */
test("chat timers clock identity", () => {
  const previousZone = process.env.TZ;
  process.env.TZ = "Asia/Jerusalem";
  const original = Date.prototype.toLocaleString;
  Date.prototype.toLocaleString = function (this: Date, _locale, options) {
    return original.call(this, "en-US", { ...options, timeZone: "Asia/Jerusalem" });
  };
  try {
    const cases: unknown[] = [];
    const formatLocal = (ms: number) => new Date(ms).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
    const parseDate = (text: string) => {
      const t = Date.parse(text.trim().replace(" ", "T"));
      return Number.isNaN(t) ? null : t;
    };
    const localDay = (after: number, offset: number, hour: number, minute: number) => {
      const base = new Date(after);
      const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hour, minute, 0, 0);
      return { at: day.getTime(), weekday: day.getDay() };
    };
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const offset = (ms: number) => -new Date(ms).getTimezoneOffset();
    const instants = [
      Date.parse("2026-11-15T09:00:00Z"), // winter, UTC+2
      Date.parse("2026-07-15T09:00:00Z"), // summer, UTC+3
      Date.parse("2026-03-27T00:30:00Z"), // spring forward: 02:30 local is skipped
      Date.parse("2026-03-27T01:30:00Z"), // just after the spring change
      Date.parse("2026-10-25T00:30:00Z"), // fall back: 02:30 local happens twice
      Date.parse("2026-10-25T01:30:00Z"), // just after the fall change
      Date.parse("2026-12-31T22:00:00Z"), // local midnight, end of month
      Date.parse("2026-01-01T00:00:00Z"), // local 02:00, start of year
      Date.parse("2026-02-28T22:30:00Z"), // local 00:30 on the 1st of March
      Date.parse("2026-03-31T21:59:00Z"), // local 23:59 on the 31st
    ];
    for (const ms of instants) {
      cases.push({ kind: "clock", ms, zone, offset: offset(ms), iso: new Date(ms).toISOString(), format: formatLocal(ms), parse: parseDate(new Date(ms).toISOString()) });
    }
    const texts = [
      "2026-11-15T09:00", "2026-11-15 09:00", "2026-11-15T09:00:00Z", "2026-11-15T09:00+02:00",
      "2026-03-27T02:30", "2026-10-25T02:30", "2026-12-31T23:59", "2026-01-01T00:00",
      "2026-02-28T23:30", "2026-03-31T23:59", "2026-11-15", "soon", "2026-13-01T09:00", "2026-11-15T24:00",
    ];
    for (const text of texts) cases.push({ kind: "parse", text, output: parseDate(text) });
    const days: [number, number, number, number][] = [
      [Date.parse("2026-03-26T12:00:00Z"), 0, 2, 30], // spring-forward day, skipped time
      [Date.parse("2026-03-26T12:00:00Z"), 1, 2, 30], // the day after
      [Date.parse("2026-10-24T12:00:00Z"), 0, 2, 30], // fall-back day, repeated time
      [Date.parse("2026-10-24T12:00:00Z"), 1, 2, 30], // the day after
      [Date.parse("2026-12-31T12:00:00Z"), 0, 0, 0], // midnight, end of month
      [Date.parse("2026-12-31T12:00:00Z"), 1, 0, 0], // the 1st of January
      [Date.parse("2026-02-28T12:00:00Z"), 0, 23, 59], // end of month
      [Date.parse("2026-02-28T12:00:00Z"), 1, 0, 0], // the 1st of March
      [Date.parse("2026-11-15T09:00:00Z"), 0, 9, 0], // ordinary day
      [Date.parse("2026-11-15T09:00:00Z"), 2, 8, 30], // two days on
    ];
    for (const [after, offset, hour, minute] of days) {
      cases.push({ kind: "local-day", after, offset, hour, minute, output: localDay(after, offset, hour, minute) });
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_timers_clock", cases);
    assert.deepEqual(readGolden("chat_timers_clock").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
  } finally {
    Date.prototype.toLocaleString = original;
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
});
