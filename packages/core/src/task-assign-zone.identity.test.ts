/**
 * The cases `task_assign_zone.rs` replays: the real Asia/Jerusalem `LocalZone` (both daylight-saving changes,
 * midnight, end of month, and the edges of the date range). Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the
 * fixture; every run compares it with what the TypeScript gives now.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { clock, localDay, nextLocalMidnight } from "./work-loop.js";

test("task_assign_zone golden cases", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "Asia/Jerusalem";
  try {
    const cases: { op: string; input: unknown; output: unknown }[] = [];
    const record = (op: string, input: unknown, output: unknown) => cases.push({ op, input, output });
    // Local wall-clock times in Asia/Jerusalem, as the TypeScript reads them.
    const at = (year: number, month: number, day: number, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();
    const times: number[] = [
      // Both daylight-saving changes in 2026: spring forward on 2026-03-27 (02:00 -> 03:00) and fall back on
      // 2026-10-25 (02:00 -> 01:00), around the transition instants.
      at(2026, 3, 27, 0, 59), at(2026, 3, 27, 1, 59), at(2026, 3, 27, 2, 0), at(2026, 3, 27, 2, 30), at(2026, 3, 27, 3, 0), at(2026, 3, 27, 3, 1),
      at(2026, 10, 25, 0, 59), at(2026, 10, 25, 1, 0), at(2026, 10, 25, 1, 30), at(2026, 10, 25, 1, 59), at(2026, 10, 25, 2, 0), at(2026, 10, 25, 2, 1),
      // Midnight and the end of a month.
      at(2026, 11, 23, 0, 0), at(2026, 11, 23, 23, 59), at(2026, 11, 30, 23, 59), at(2026, 12, 1, 0, 0),
      at(2026, 1, 31, 23, 59), at(2026, 2, 1, 0, 0), at(2026, 2, 28, 23, 59), at(2026, 3, 1, 0, 0),
      at(2024, 2, 29, 23, 59), at(2024, 3, 1, 0, 0),
      // The edges of the date range, as the task_assign fixture has them.
      0, -1, -0.5, -8_640_000_000_000_000, 8_640_000_000_000_001, Number.NaN,
    ];
    for (const ms of times) {
      record("localDay", ms, localDay(ms));
      record("nextLocalMidnight", ms, nextLocalMidnight(ms));
      record("clock", ms, clock(ms));
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("task_assign_zone", cases);
    assert.deepEqual(readGolden("task_assign_zone").map((i: unknown) => JSON.stringify(i)), cases.map((i) => JSON.stringify(i)));
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});
