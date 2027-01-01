/**
 * Golden cases for the Rust port of the TimerClock half (apps/kesherd/crates/kesher-core/src/chat_timers_clock.rs):
 * `parseWhen` and the local formatting of `chat-timers.ts`, under Asia/Jerusalem. The TypeScript writes one
 * `JSON.stringify` line per case, and `cargo test` must read and write the same bytes. Made-up data only.
 * Run with `TZ=Asia/Jerusalem node --conditions=source --import tsx packages/core/src/chat-timers-clock.identity.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { useZone } from "../../../tools/identity/zones.mjs";
import { parseWhen } from "./chat-timers.js";

process.env.TZ = "Asia/Jerusalem";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

/** `local_day`: the day `nextRun` of chat-schedule.ts builds from local calendar fields, and its weekday. */
function localDay(after: number, offset: number, hour: number, minute: number): [number, number] {
  const base = new Date(after);
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hour, minute, 0, 0);
  return [d.getTime(), d.getDay()];
}

test("chat timers clock identity cases", () => {
  cases.push({ fn: "zone", in: "Asia/Jerusalem", out: useZone("Asia/Jerusalem") });

  // parseWhen: relative delays, absolute local times, and the refusals.
  const now = Date.parse("2026-12-28T10:00:00Z");
  for (const input of [
    { in: "45m" }, { in: "2 hours" }, { in: "1d" }, { in: "90s" }, { in: "1.5h" }, { in: "in 30 minutes" },
    { in: "tomorrow" }, { in: "45" }, { in: "1x" }, { in: "  " },
    { at: "2026-11-15T09:00" }, { at: "2026-11-15 09:00" }, { at: "2026-12-01T09:00Z" }, { at: "2026-12-01T09:00+02:00" },
    { at: "2026-12-31T23:30" }, { at: "2027-01-01T00:00" }, { at: "2026-13-01T09:00" }, { at: "2026-12-01T25:00" },
    { at: "2026-12-01T09:00:30.25" }, {},
  ]) {
    add("parse", { ...input, now }, parseWhen(input, now));
  }
  // Both daylight-saving changes in Asia/Jerusalem: the spring gap and the autumn repeat.
  const springNow = Date.parse("2027-03-25T22:00:00Z");
  for (const at of ["2027-03-26T02:30", "2027-03-26T03:30", "2027-03-26T01:30"]) {
    add("parse", { at, now: springNow }, parseWhen({ at }, springNow));
  }
  const autumnNow = Date.parse("2027-10-30T22:00:00Z");
  for (const at of ["2027-10-31T01:30", "2027-10-31T02:30", "2027-10-31T00:30"]) {
    add("parse", { at, now: autumnNow }, parseWhen({ at }, autumnNow));
  }

  // format_local: `new Date(due).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })`,
  // with the locale fixed so the cases are the same on every computer.
  const format = (ms: number) => new Date(ms).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  for (const text of [
    "2027-03-25T23:59:00Z", "2027-03-26T00:00:00Z", "2027-03-26T00:30:00Z",
    "2027-10-30T23:30:00Z", "2027-10-31T00:30:00Z", "2027-10-31T01:00:00Z",
    "2027-01-01T22:00:00Z", "2026-12-31T21:59:00Z", "2026-12-31T22:00:00Z",
    "2026-12-28T10:00:00Z", "1969-12-31T23:00:00Z",
  ]) {
    const ms = Date.parse(text);
    add("format", ms, format(ms));
    add("iso", ms, new Date(ms).toISOString());
  }

  // local_day: midnight, end of month, and both daylight-saving changes.
  for (const [after, offset, hour, minute] of [
    ["2026-12-28T10:00:00Z", 0, 9, 0], ["2026-12-28T10:00:00Z", 1, 9, 0], ["2026-12-28T10:00:00Z", 2, 0, 0],
    ["2026-12-31T21:00:00Z", 0, 23, 59], ["2026-12-31T21:00:00Z", 1, 0, 0],
    ["2027-03-25T22:00:00Z", 0, 2, 30], ["2027-03-25T22:00:00Z", 0, 3, 30], ["2027-03-25T22:00:00Z", 1, 2, 30],
    ["2027-10-30T22:00:00Z", 0, 1, 30], ["2027-10-30T22:00:00Z", 0, 2, 30], ["2027-10-30T22:00:00Z", 1, 1, 30],
  ] as const) {
    add("localDay", { after: Date.parse(after), offset, hour, minute }, localDay(Date.parse(after), offset, hour, minute));
  }

  // wake_after: the delay is recorded and passed to the callback, unchanged.
  for (const delay of [1000, 0, 86_400_000, null]) {
    add("wake", delay, [delay]);
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("chat_timers_clock", cases);
  } else {
    assert.deepEqual(readGolden("chat_timers_clock"), JSON.parse(JSON.stringify(cases)));
  }
});
