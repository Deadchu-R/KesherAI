import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error plain JS helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { batchMessage, CommitBatcher } from "./commit-batch.js";
import { runNoteAllowed } from "./run-notify.js";

/** One step of a batcher script: a write, a flush, or the timer firing; `fail` makes the next commit throw. */
interface Op {
  op: "mark" | "flush" | "fire";
  message?: string;
  at?: number;
  rethrow?: boolean;
  fail?: boolean;
}

/** Runs a script on a real CommitBatcher with a fake clock, timer and commit; returns what happened, in order. */
async function trace(quietMs: number, maxWaitMs: number | undefined, ops: Op[]): Promise<unknown[]> {
  const events: unknown[] = [];
  let clock = 0;
  let fail = false;
  let nextTimer = 1;
  let lastFn: (() => void) | undefined;
  const b = new CommitBatcher(
    async (message) => {
      events.push(["commit", message]);
      if (fail) throw new Error("commit failed");
    },
    { quietMs, ...(maxWaitMs === undefined ? {} : { maxWaitMs }) },
    (e) => events.push(["error", (e as Error).message]),
    () => clock,
    (fn, ms) => {
      events.push(["timer", ms]);
      lastFn = fn;
      return nextTimer++;
    },
    () => {
      events.push(["clear"]);
      lastFn = undefined;
    },
  );
  for (const o of ops) {
    if (o.at !== undefined) clock = o.at;
    fail = o.fail === true;
    try {
      if (o.op === "mark") await b.mark(o.message ?? "");
      else if (o.op === "flush") await b.flush(o.rethrow === true);
      else if (lastFn) {
        lastFn();
        await b.exclusive(async () => undefined);
      }
    } catch (e) {
      events.push(["reject", (e as Error).message]);
    }
    events.push(["waiting", b.waiting]);
  }
  return events;
}

const many = Array.from({ length: 25 }, (_, i) => `note ${i}`);
const scripts: Array<[number, number | undefined, Op[]]> = [
  [0, undefined, [{ op: "mark", message: "one" }, { op: "mark", message: "two" }, { op: "flush" }]],
  [0, undefined, [{ op: "mark", message: "one", fail: true }, { op: "mark", message: "two" }]],
  [1000, undefined, [{ op: "mark", message: "a", at: 0 }, { op: "mark", message: "b", at: 400 }, { op: "fire", at: 1400 }]],
  [1000, 3000, [{ op: "mark", message: "a", at: 0 }, { op: "mark", message: "b", at: 900 }, { op: "mark", message: "c", at: 1800 }, { op: "mark", message: "d", at: 2700 }, { op: "mark", message: "e", at: 3500 }]],
  [1000, 500, [{ op: "mark", message: "a", at: 10 }, { op: "mark", message: "b", at: 2000 }, { op: "flush" }]],
  [1000, undefined, [{ op: "flush" }, { op: "fire" }, { op: "mark", message: "inbox: x", at: 5 }, { op: "flush", at: 9, fail: true, rethrow: true }, { op: "flush", at: 20 }]],
  [1000, undefined, [{ op: "mark", message: "a", at: 0 }, { op: "flush", at: 3, fail: true }, { op: "mark", message: "b", at: 400000 }, { op: "flush", at: 400001 }]],
  [50, undefined, [{ op: "mark", message: "שלום", at: 0 }, { op: "mark", message: "inbox: עולם", at: 1 }, { op: "fire", at: 60 }]],
  [-5, undefined, [{ op: "mark", message: "x" }]],
  [1000, undefined, [{ op: "mark", message: "", at: 0 }, { op: "flush" }]],
];

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  const messageCases: string[][] = [
    [],
    ["only"],
    ["same", "same"],
    ["a", "b"],
    ["inbox: first", "second", "inbox: inbox: third"],
    ["שלום", "inbox: עולם", "שלום"],
    ["", ""],
    ["", "x"],
    many,
    many.slice(0, 20),
    many.slice(0, 21),
    [...many, ...many],
  ];
  for (const m of messageCases) cases.push({ fn: "batchMessage", in: m, out: batchMessage(m) });
  const kinds = [undefined, "run-done", "run-failed", "run-approval", "other", "", "RUN-DONE"];
  const switches: Array<Record<string, unknown>> = [
    {},
    { runDone: true },
    { runDone: false },
    { runDone: "yes" },
    { runDone: 1 },
    { runFailed: false },
    { runFailed: true },
    { runFailed: "no" },
    { runFailed: null },
    { runApproval: false },
    { runApproval: 0 },
    { runDone: false, runFailed: false, runApproval: false },
    { runDone: true, runFailed: true, runApproval: true },
  ];
  for (const kind of kinds) {
    for (const n of switches) {
      cases.push({ fn: "runNoteAllowed", in: { ...(kind === undefined ? {} : { kind }), n }, out: runNoteAllowed(kind as never, n as never) });
    }
  }
  for (const [quietMs, maxWaitMs, ops] of scripts) {
    cases.push({ fn: "batcher", in: { quietMs, ...(maxWaitMs === undefined ? {} : { maxWaitMs }), ops }, out: await trace(quietMs, maxWaitMs, ops) });
  }
  return cases;
}

test("commit_batch matches its Rust fixture", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("commit_batch", cases);
  const golden = readGolden("commit_batch") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c)));
});
