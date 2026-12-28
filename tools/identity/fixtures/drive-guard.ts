/** Golden cases for drive_guard.rs (CX4.2): drive-guard.ts. Made-up readings only. */
import { DriveGuard, LOW_SPACE_NOTE, LOW_SPACE_NOTICE, PAUSE_BELOW, RESUME_ABOVE, RESUMED_NOTICE } from "../../../packages/core/src/drive-guard.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

add("texts", null, [PAUSE_BELOW, RESUME_ABOVE, LOW_SPACE_NOTE, [LOW_SPACE_NOTICE.title, LOW_SPACE_NOTICE.body], [RESUMED_NOTICE.title, RESUMED_NOTICE.body]]);

const G = 1024 ** 3;
// A reading that JSON cannot hold is written as a word.
const readings: (number | "none" | "nan" | "inf")[] = [50 * G, 20 * G, 20 * G - 1, "none", "nan", "inf", 25 * G, 30 * G, 30 * G + 1, 25 * G, 0, 31 * G, -1, 1e21];
const value = (r: (typeof readings)[number]) => (r === "none" ? undefined : r === "nan" ? NaN : r === "inf" ? Infinity : r);
for (const [limits, list] of [[null, readings], [[10, 20], [15, 9, 15, 20, 21, 10, 9.5]], [[20, 10], [15, 15, 15, 5, 25]]] as const) {
  const guard = limits ? new DriveGuard(limits[0], limits[1]) : new DriveGuard();
  const out = list.map((r) => ({ ...guard.update(value(r)), free: guard.freeBytes ?? null, now: guard.paused }));
  add("guard", { limits, readings: list }, out);
}

writeGolden("drive-guard", cases);
