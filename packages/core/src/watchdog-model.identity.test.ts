import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { IDLE_MS, SLOW_MS, WatchdogModel, type WatchEngine } from "./watchdog-model.js";
import { LoadRefusedError } from "./load-rules.js";

type Op = { op: "ask" } | { op: "idle" } | { op: "stop" } | { op: "set"; set: Record<string, unknown> };
interface Env {
  file: string | null;
  second: boolean;
  slowMs: number;
  fail: "none" | "ask" | "load" | "refused" | "loaded";
  paused: boolean;
  loaded: string | null;
}

const REFUSED = "טעינה אסורה בשעות היום";

/** Runs one scenario on a fake engine and a fake clock. */
async function run(ops: Op[]) {
  const env: Env = { file: "router.gguf", second: true, slowMs: 100, fail: "none", paused: false, loaded: null };
  let now = 0;
  let idle: (() => void) | undefined;
  const events: string[] = [];
  const logs: string[] = [];
  const m = new WatchdogModel({
    modelPath: async () => env.file ?? undefined,
    make: (cpu) => {
      if (!env.second) return undefined;
      const e: WatchEngine = {
        load: async (f) => {
          if (env.fail === "load") throw new Error("boom");
          if (env.fail === "refused") throw new LoadRefusedError(REFUSED, "day");
          events.push(`load ${cpu ? "cpu" : "gpu"} ${f}`);
        },
        stop: async (r) => void events.push(`stop ${r}`),
        ask: async (s, p) => {
          if (env.fail === "ask") throw new Error("boom");
          events.push(`ask ${cpu ? "cpu" : "gpu"} ${s}|${p}`);
          now += cpu ? env.slowMs : 100;
          return '{"state":"ok","why":"בסדר"}';
        },
      };
      return e;
    },
    loaded: () => (env.loaded === null ? undefined : async () => {
      if (env.fail === "loaded") throw new Error("boom");
      return env.loaded as string;
    }),
    now: () => now,
    paused: () => env.paused,
    setTimer: (fn, ms) => {
      events.push(`timer ${ms}`);
      idle = fn;
      return 1;
    },
    clearTimer: () => {
      events.push("timer clear");
      idle = undefined;
    },
    log: (l) => logs.push(l),
  });
  const steps: unknown[] = [];
  for (const o of ops) {
    if (o.op === "set") Object.assign(env, o.set);
    else if (o.op === "ask") steps.push({ result: (await m.ask("בדיקה s", "p?", new AbortController().signal)) ?? null, gpu: m.gpu, idle: !!idle });
    else if (o.op === "idle") {
      idle?.();
      await new Promise((r) => setImmediate(r));
      steps.push({ gpu: m.gpu, idle: !!idle });
    } else {
      await m.stop();
      steps.push({ gpu: m.gpu, idle: !!idle });
    }
  }
  return { steps, events, logs };
}

const ask: Op = { op: "ask" };
const set = (s: Record<string, unknown>): Op => ({ op: "set", set: s });
const SCENARIOS: { name: string; ops: Op[] }[] = [
  { name: "load, reuse, idle, load again", ops: [ask, ask, { op: "idle" }, ask] },
  { name: "slow cpu moves to gpu", ops: [set({ slowMs: SLOW_MS + 1 }), ask, ask] },
  { name: "exactly slow limit stays on cpu", ops: [set({ slowMs: SLOW_MS }), ask, ask] },
  { name: "no model file logs once", ops: [set({ file: null }), ask, ask] },
  { name: "no second instance logs once", ops: [set({ second: false }), ask, ask] },
  { name: "router model reused", ops: [set({ second: false, loaded: "reused" }), ask, ask] },
  { name: "router model fails", ops: [set({ second: false, loaded: "reused", fail: "loaded" }), ask, ask] },
  { name: "game pauses and unloads", ops: [ask, set({ paused: true }), ask, set({ paused: false }), ask] },
  { name: "ask failure unloads", ops: [set({ fail: "ask" }), ask, set({ fail: "none" }), ask] },
  { name: "load failure", ops: [set({ fail: "load" }), ask, ask] },
  { name: "refused load logs once", ops: [set({ fail: "refused" }), ask, ask] },
  { name: "stop unloads", ops: [ask, { op: "stop" }, { op: "stop" }, ask] },
  { name: "idle with nothing loaded", ops: [{ op: "idle" }] },
];

test("watchdog model: the Rust port reads the same cases", async () => {
  const cases: unknown[] = [{ name: "constants", out: { SLOW_MS, IDLE_MS } }];
  for (const s of SCENARIOS) cases.push({ name: s.name, ops: s.ops, out: await run(s.ops) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("watchdog_model", cases);
  const golden = readGolden("watchdog_model");
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c)));
});
