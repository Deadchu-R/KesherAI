/**
 * Golden cases for the Rust port's real LocalZone (apps/kesherd/crates/kesher-core/src/task_assign_zone.rs): the local
 * day, midnight and clock of `work-loop.ts` under Asia/Jerusalem. The TypeScript writes one `JSON.stringify` line per
 * case, and `cargo test` must read and write the same bytes. Made-up data only.
 * Run with `TZ=Asia/Jerusalem node --conditions=source --import tsx --test packages/core/src/task-assign-zone.identity.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { useZone } from "../../../tools/identity/zones.mjs";
import { clock, localDay, nextLocalMidnight } from "./work-loop.js";

test("task assign zone identity cases", () => {
  const previous = process.env.TZ;
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
  try {
    cases.push({ fn: "zone", in: "Asia/Jerusalem", out: useZone("Asia/Jerusalem") });
    const instants: number[] = [];
    // Both daylight-saving changes (spring 2026-03-27, autumn 2026-10-25), minute by minute around them.
    for (const change of ["2026-03-27T00:00:00Z", "2026-10-24T23:00:00Z"]) {
      for (const minutes of [-1440, -90, -61, -60, -30, -1, 0, 1, 30, 59, 60, 61, 90, 1440]) {
        instants.push(Date.parse(change) + minutes * 60_000);
      }
    }
    // Midnight and the ends of months and years.
    for (const [year, month, day] of [[2026, 0, 31], [2026, 1, 28], [2028, 1, 29], [2026, 3, 30], [2026, 11, 31]] as const) {
      const late = new Date(year, month, day, 23, 59, 59, 999).getTime();
      instants.push(late, late + 1);
    }
    instants.push(Date.parse("1996-06-15T12:00:00Z"), Date.parse("2039-12-30T12:00:00.250Z"), 8_640_000_000_000_001);
    for (const ms of instants) {
      add("localDay", ms, localDay(ms));
      add("nextLocalMidnight", ms, nextLocalMidnight(ms));
      add("clock", ms, clock(ms));
    }
    // Wall times that the clock skips or repeats.
    for (const [month, day, hour, minute] of [[2, 27, 1, 59], [2, 27, 2, 0], [2, 27, 2, 30], [2, 27, 3, 0], [9, 25, 0, 59], [9, 25, 1, 0], [9, 25, 1, 30], [9, 25, 2, 0]] as const) {
      add("resolve", Date.UTC(2026, month, day, hour, minute), new Date(2026, month, day, hour, minute).getTime());
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("task_assign_zone", cases);
  } else {
    assert.deepEqual(readGolden("task_assign_zone"), JSON.parse(JSON.stringify(cases)));
  }
});
