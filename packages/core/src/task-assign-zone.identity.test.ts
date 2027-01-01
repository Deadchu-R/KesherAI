import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { clock, localDay, nextLocalMidnight } from "./work-loop.js";

/**
 * The cases `task_assign_zone.rs` replays: the real Asia/Jerusalem zone, as the TypeScript `Date` reads it under
 * `TZ=Asia/Jerusalem`. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture first; every run compares it.
 */
test("task_assign_zone golden cases", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "Asia/Jerusalem";
  try {
    const cases: { op: string; input: unknown; output: unknown }[] = [];
    const record = (op: string, input: unknown, output: unknown) => cases.push({ op, input, output });
    // Local times in 2026 (the last Friday of March is the 27th, of October the 30th).
    const at = (month: number, day: number, h = 0, m = 0) => new Date(2026, month, day, h, m).getTime();
    const utc = (year: number, month: number, day: number, h = 0, m = 0) => Date.UTC(year, month, day, h, m);
    const times: unknown[] = [
      // Spring daylight-time change: 02:00 local on the last Friday of March (00:00 UTC).
      at(2, 27, 0, 30), at(2, 27, 1, 59), at(2, 27, 2, 30), at(2, 27, 3, 0), at(2, 27, 3, 30),
      utc(2026, 2, 26, 23, 59), utc(2026, 2, 27, 0), utc(2026, 2, 27, 0, 30), utc(2026, 2, 27, 1),
      // Autumn daylight-time change: 02:00 local on the last Friday of October (23:00 UTC the day before).
      at(9, 30, 0, 30), at(9, 30, 1, 59), at(9, 30, 2, 30), at(9, 30, 3, 0), at(9, 30, 3, 30),
      utc(2026, 9, 29, 22, 59), utc(2026, 9, 29, 23), utc(2026, 9, 29, 23, 30), utc(2026, 9, 30, 0),
      // Midnight and the end of a month.
      at(0, 31, 23, 59), at(0, 31, 23, 59).valueOf() + 1, at(1, 28, 23, 59), at(1, 28, 23, 59).valueOf() + 1,
      at(3, 30, 23, 59), at(3, 30, 23, 59).valueOf() + 1, at(11, 31, 23, 59), at(11, 31, 23, 59).valueOf() + 1,
      at(10, 23, 0, 1), at(10, 23, 23, 59), at(10, 23, 23, 59).valueOf() + 1,
      // Before the fixed offsets, and the first daylight-time change of 1942.
      utc(1942, 3, 1), utc(1942, 3, 1, 0, 30), utc(1942, 3, 1, 1), utc(1942, 3, 1, 2), utc(1942, 3, 1, 3),
      utc(1941, 11, 31, 23, 59), utc(1942, 0, 1), utc(1900, 5, 15, 12), utc(1800, 0, 1),
      // Year 0, the epoch, and the ends of the Date range.
      Date.parse("0000-02-29T00:00:00Z"), Date.parse("0000-02-29T00:00:00Z") + 1, 0, -1, -0.5, 0.5,
      -8_640_000_000_000_000, 8_640_000_000_000_000, -8_640_000_000_000_001, 8_640_000_000_000_001, null,
    ];
    for (const ms of times) {
      const time = ms ?? Number.NaN;
      record("localDay", ms, localDay(time));
      record("nextLocalMidnight", ms, nextLocalMidnight(time));
      record("clock", ms, clock(time));
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("task_assign_zone", cases);
    assert.deepEqual(readGolden("task_assign_zone").map((i: unknown) => JSON.stringify(i)), cases.map((i) => JSON.stringify(i)));
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});
