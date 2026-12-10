import assert from "node:assert/strict";
import { test } from "node:test";
import { isStuckNote, localDayOf, stuckMinutes, stuckNote, stuckOutcome, stuckStopActive } from "@kesher/shared";
import { limitsFor, RunGuard, RunWatch } from "./agent-watch.js";
import { stuckStopText, stuckStopTools } from "./stuck-stop-tools.js";
import { chatGuardOn, watchChatTurns } from "./chat-run-guard.js";
import { waitFor } from "./test-util.js";

const MIN = 60_000;
/** A schedule that is open only 23:00-08:00 every day (the autonomous hours). */
const night = { enabled: true, from: "23:00", to: "08:00" };
const at = (h: number, m = 0) => new Date(2026, 11, 9, h, m).getTime();

test("a run with no new step or file change for X minutes stalls; a step restarts the clock", async () => {
  let t = 0;
  const w = new RunWatch(limitsFor(0, { stallMinutes: 15 }), () => t, async () => ({ fp: "same", files: [] }));
  assert.equal(await w.check(), undefined);
  t = 14 * MIN;
  assert.equal(await w.check(), undefined);
  w.step({ tool: "read", args: "a" });
  t = 28 * MIN;
  assert.equal(await w.check(), undefined, "the step at 14 min restarted the window");
  t = 30 * MIN;
  assert.equal(await w.check(), "stall");
});

test("a run that waits (approval, model load, engine job) is never stopped, and the clock restarts after it", async () => {
  let t = 0;
  let waiting = true;
  const w = new RunWatch(limitsFor(0, { stallMinutes: 15 }), () => t, async () => ({ fp: "same", files: [] }), () => waiting);
  t = 60 * MIN;
  assert.equal(await w.check(), undefined, "held for an hour");
  waiting = false;
  t = 70 * MIN;
  assert.equal(await w.check(), undefined, "only 10 min since the wait ended");
  t = 76 * MIN;
  assert.equal(await w.check(), "stall");
});

test("the guard orders the stop on a stall and only once", async () => {
  let t = 0;
  const stops: string[] = [];
  const guard = new RunGuard(new RunWatch(limitsFor(0, { stallMinutes: 5 }), () => t, async () => ({ fp: "x", files: [] })), { log: () => undefined, stop: (r) => stops.push(r) }, () => t);
  t = 6 * MIN;
  await guard.tick();
  await guard.tick();
  assert.deepEqual(stops, ["stall"]);
});

test("restart once: the first stop requeues, the second fails", () => {
  assert.equal(stuckOutcome(undefined), "requeue");
  assert.equal(stuckOutcome(0), "requeue");
  assert.equal(stuckOutcome(1), "fail");
  assert.match(stuckNote(15, "requeue"), /^Stopped: no progress for 15 min.*back to the queue once.*אין התקדמות/);
  assert.match(stuckNote(15, "fail"), /failed for your review/);
  assert.ok(isStuckNote(stuckNote(15, "fail")));
  assert.ok(!isStuckNote("The agent changed no files."));
});

test("minutes: default 15, clamped to 1-120", () => {
  assert.equal(stuckMinutes(undefined), 15);
  assert.equal(stuckMinutes({ minutes: 0 }), 15);
  assert.equal(stuckMinutes({ minutes: 7 }), 7);
  assert.equal(stuckMinutes({ minutes: 999 }), 120);
});

test("hours: only inside the autonomous hours, unless the owner turned it on for today; never for a run started by hand", () => {
  const base = { autonomousHours: night };
  assert.equal(stuckStopActive({ ...base, now: at(2) }), true);
  assert.equal(stuckStopActive({ ...base, now: at(14) }), false, "daytime, the owner is at the PC");
  assert.equal(stuckStopActive({ ...base, settings: { ownerDay: localDayOf(at(14)) }, now: at(14) }), true, "on for today");
  assert.equal(stuckStopActive({ ...base, settings: { ownerDay: "2026-12-08" }, now: at(14) }), false, "yesterday's choice is over");
  assert.equal(stuckStopActive({ ...base, settings: { enabled: false }, now: at(2) }), false);
  assert.equal(stuckStopActive({ ...base, byHand: true, now: at(2) }), false);
});

test("a chat turn is stopped by itself with a note, but not while it waits or a heavy job runs", async () => {
  let t = 0;
  const handlers: Array<(e: never) => void> = [];
  const notes: string[] = [];
  let stops = 0;
  const chat = {
    on: (_: "event", f: (e: never) => void) => void handlers.push(f),
    off: () => undefined,
    runGuardAdvice: () => undefined,
    note: (x: string) => void notes.push(x),
    stop: () => void stops++,
  };
  let heavy = false;
  const off = watchChatTurns(chat as never, { on: () => false, limits: () => ({}), now: () => t, everyMs: 10, autoStop: () => 15, hold: () => heavy });
  const emit = (e: unknown) => handlers.forEach((f) => f(e as never));
  emit({ type: "status", status: "running" });
  heavy = true;
  t = 40 * MIN;
  await new Promise((r) => setTimeout(r, 40)); // flake-scan-ok: a negative check, the watcher ticks every 10 ms and must NOT stop
  assert.equal(stops, 0, "a long engine job holds the clock");
  heavy = false;
  t = 50 * MIN;
  await new Promise((r) => setTimeout(r, 40)); // flake-scan-ok: a negative check, the watcher ticks every 10 ms and must NOT stop
  assert.equal(stops, 0, "10 min after the job");
  t = 60 * MIN;
  await waitFor(() => stops === 1);
  assert.equal(stops, 1);
  assert.match(notes[0] ?? "", /no progress for 15 min/);
  off();
});

test("without autoStop a chat only advises (the older behaviour)", () => {
  assert.equal(chatGuardOn({}), true);
  assert.match(stuckStopText({ autonomousHours: night }, at(14)), /on: .*15 minutes/);
  assert.match(stuckStopText({ stuckStop: { enabled: false } }, at(2)), /off/);
});

test("the chat tool changes the setting through the settings route and refuses an empty call", async () => {
  const sent: unknown[] = [];
  const tools = stuckStopTools({ inbox: () => ({}), putInbox: async (b) => void sent.push(b), now: () => at(2) });
  const set = tools.find((x) => x.spec.name === "stuck_stop_set")!;
  assert.equal(set.risk, "write");
  await set.run({ minutes: 20, today: true }, {} as never);
  assert.deepEqual(sent, [{ stuckStop: { today: true, minutes: 20 } }]);
  await assert.rejects(() => set.run({}, {} as never), /Nothing to change/);
});

test("the status tool opens the chat card: it sets the stuck-stop surface with the read time", async () => {
  const tools = stuckStopTools({ inbox: () => ({}), putInbox: async () => undefined, now: () => at(2) });
  const out = await tools.find((x) => x.spec.name === "stuck_stop_status")!.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "stuck-stop", data: { at: at(2) } });
  assert.match(out.output, /on: .*15 minutes/);
});
