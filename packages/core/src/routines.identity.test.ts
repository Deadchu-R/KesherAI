import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_ROUTINES, foundNothing, nextRun, pageChange, parseAt, QUIET_NOTE, ROUTINE_CHAT_LIMIT_MS, routineLocalHeld, type Schedule, startsAgent, WHEN_FREE_WAIT_MS, type Routine } from "./routines.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

process.env.TZ = "UTC";

const T = Date.UTC(2026, 11, 28, 10, 30);
const H = 3_600_000;
const SCHEDULES: Schedule[] = [
  { kind: "daily", time: "08:00" }, { kind: "daily", time: "23:59", days: [1, 3] }, { kind: "daily", time: "10:30", days: [] }, { kind: "daily", time: "10:31", days: [9] }, { kind: "daily", time: "25:00" }, { kind: "daily", time: "x" },
  { kind: "every", minutes: 1 }, { kind: "every", minutes: 90 }, { kind: "page", url: "https://made.up", minutes: 1 }, { kind: "page", url: "https://made.up", minutes: 60 },
  { kind: "startup" }, { kind: "startup", delayMinutes: 0 }, { kind: "startup", delayMinutes: 500 }, { kind: "folder", path: "/x" }, { kind: "download" },
  { kind: "once", at: "2026-12-28T12:00" }, { kind: "once", at: "2026-12-28 09:00" }, { kind: "once", at: "2026-12-29T00:00:00+02:00" }, { kind: "once", at: "2026-12-29" }, { kind: "once", at: "soon" },
];
const AT = ["2026-12-28T12:00", " 2026-12-28 12:00:05 ", "2026-12-28T12:00:05.123Z", "2026-12-28T12:00-03:30", "2026-12-28T24:00", "2026-02-29T10:00", "2028-02-29T10:00", "2026-13-01T10:00", "2026-12-28T10:61", "2026-12-28", "", "tomorrow 10:00"];
const SAID = ["", "  ", "NOTHING", "Nothing new.", "nothing to see", "nothingness", "NO", "**None**", "n/a", "NA", "no updates", "No update.", "nope!", "אין", "אין חדש", "כלום", "לא", "«אין מה לדווח»", "Yes", "not nothing", "I found nothing"];

test("routines identity fixture matches TypeScript", () => {
  const cases: unknown[] = [{ op: "constants", in: null, out: [QUIET_NOTE, WHEN_FREE_WAIT_MS, ROUTINE_CHAT_LIMIT_MS, DEFAULT_ROUTINES] }];
  for (const type of ["prompt", "self-work", "inbox-run", "pipeline", "digest", "loop", "inbox-pause"]) cases.push({ op: "startsAgent", in: type, out: startsAgent({ action: { type } } as Routine) });
  for (const s of SAID) cases.push({ op: "foundNothing", in: s, out: foundNothing(s) });
  for (const at of AT) cases.push({ op: "parseAt", in: at, out: parseAt(at) });
  for (const s of SCHEDULES) for (const [last, started] of [[null, null], [T - 10 * H, T - H], [T - H / 2, T - H], [T + H, T]] as const)
    cases.push({ op: "nextRun", in: [s, T, last, started], out: nextRun(s, T, last ?? undefined, started ?? undefined) });
  const long = Array.from({ length: 40 }, (_, i) => `line ${i} ${"x".repeat(250)}`).join("\n");
  for (const [a, b] of [["a\nb", "a\n b \n"], ["a\nb", "b\nc\nc"], ["", long], [long, ""], ["א\r\nב", "א\nג"]]) cases.push({ op: "pageChange", in: [a, b], out: pageChange(a!, b!) });
  const registry = { resolve: (id: string) => { if (id === "gone") throw new Error("gone"); return { provider: id === "bare" ? {} : { location: id === "cloud" ? "cloud" : "local" } }; } };
  for (const id of [null, "", "local", "cloud", "bare", "gone"]) for (const at of [T, Date.UTC(2026, 11, 28, 23, 30), Date.UTC(2026, 11, 28, 3, 0)])
    for (const hours of [null, { enabled: false }, { enabled: true, from: "09:00", to: "11:00" }]) cases.push({ op: "localHeld", in: [id, at, hours], out: routineLocalHeld(registry, id ?? undefined, hours ?? undefined, at) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("routines", cases);
  assert.deepEqual(readGolden("routines").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
