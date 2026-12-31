import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  blockingChats, busyReasons, GIVE_UP_MS, InstallWhenFree, isFree, nextDay,
  RETRY_AFTER_FAIL_MS, waitStep, type ChatActivity, type FreeState, type WaitMemory,
} from "./install-when-free.js";
import { INSTALLABLES, OFFER_INSTALL_TOOL, offerInstallTool } from "./installables.js";
import { UpdateDrain } from "./update-drain.js";

async function result(run: () => unknown) {
  try {
    return { ok: await run() };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

interface Inputs {
  now: number;
  ready: boolean;
  allowed: boolean;
  state: FreeState;
  applyError?: string;
  hangAvailable?: boolean;
  hangState?: boolean;
}

type Step =
  | { patch: Partial<Inputs> }
  | { set: boolean }
  | { tick: true }
  | { overlap: true }
  | { fail: string }
  | { stop: true };

interface Scenario {
  name: string;
  inputs?: Partial<Inputs>;
  giveUpMs?: number;
  checkEveryMs?: number;
  freeEveryMs?: number;
  onFree?: boolean;
  saveFails?: boolean;
  steps: Step[];
}

const idle = { chats: 0, selfWork: false, downloads: 0, updating: false };
const start = Date.UTC(2026, 10, 30, 9);
const error = "העדכון לא הותקן: x / The update was not installed: x";
const scenarios: Scenario[] = [
  {
    name: "wait then install with a failed resume write",
    inputs: { ready: true, state: { ...idle, chats: 1 } },
    saveFails: true,
    steps: [{ set: true }, { set: true }, { patch: { state: idle } }, { tick: true }, { tick: true }, { stop: true }],
  },
  {
    name: "off, no update, overlap, turn off",
    steps: [{ tick: true }, { set: true }, { overlap: true }, { set: false }, { tick: true }],
  },
  {
    name: "hung availability recovers",
    inputs: { ready: true, hangAvailable: true },
    steps: [{ set: true }, { patch: { hangAvailable: false } }, { tick: true }],
  },
  {
    name: "hung busy check recovers",
    inputs: { ready: true, hangState: true },
    steps: [{ set: true }, { patch: { hangState: false } }, { tick: true }],
  },
  {
    name: "long notice once, give up, and plugin work at the next free moment",
    inputs: { ready: true, state: { ...idle, chats: 1 } },
    checkEveryMs: -1,
    onFree: true,
    steps: [
      { set: true }, { patch: { now: start + 90 * 60_000 } }, { tick: true }, { tick: true },
      { patch: { now: start + GIVE_UP_MS } }, { tick: true },
      { patch: { now: start + GIVE_UP_MS + 1, state: idle } }, { tick: true },
      { patch: { now: Date.UTC(2026, 11, 1, 0, 0, 0, 1), ready: false } }, { tick: true }, { tick: true }, { stop: true },
    ],
  },
  {
    name: "short custom give-up",
    inputs: { ready: true, state: { ...idle, engineBusy: 1 } },
    giveUpMs: 1_000,
    steps: [{ set: true }, { patch: { now: start + 1_000 } }, { tick: true }],
  },
  {
    name: "late install failure and hourly retry",
    inputs: { ready: true },
    steps: [
      { set: true }, { fail: error }, { tick: true },
      { patch: { now: start + RETRY_AFTER_FAIL_MS } }, { tick: true }, { stop: true },
    ],
  },
  {
    name: "immediate failure and unrelated failure",
    inputs: { ready: true, applyError: "מ".repeat(501) },
    steps: [{ fail: "manual install" }, { set: true }, { tick: true }, { stop: true }],
  },
  {
    name: "update hours release an active drain and then reopen",
    inputs: { ready: true, allowed: false, state: { ...idle, chats: 1 } },
    steps: [
      { set: true }, { patch: { allowed: true } }, { tick: true },
      { patch: { allowed: false, state: idle } }, { tick: true },
      { patch: { allowed: true } }, { tick: true },
    ],
  },
  {
    name: "plugin work cadence without a ready version",
    freeEveryMs: 100,
    onFree: true,
    steps: [{ set: true }, { patch: { now: start + 99 } }, { tick: true }, { patch: { now: start + 100 } }, { tick: true }],
  },
];

async function trace(scenario: Scenario) {
  const inputs: Inputs = { now: start, ready: false, allowed: true, state: idle, ...scenario.inputs };
  const calls: string[] = [];
  const drain = new UpdateDrain(() => inputs.now);
  const waiter = new InstallWhenFree({
    now: () => inputs.now,
    allowed: () => inputs.allowed,
    drain,
    everyMs: 3_600_000,
    lookMs: 5,
    ...(scenario.checkEveryMs === undefined ? {} : { checkEveryMs: scenario.checkEveryMs }),
    ...(scenario.giveUpMs === undefined ? {} : { giveUpMs: scenario.giveUpMs }),
    ...(scenario.freeEveryMs === undefined ? {} : { freeEveryMs: scenario.freeEveryMs }),
    ...(scenario.onFree ? { onFree: async () => { calls.push("free"); } } : {}),
    onLongDrain: () => { calls.push("notice"); },
    available: async () => {
      calls.push("available");
      return inputs.hangAvailable ? new Promise<boolean>(() => undefined) : inputs.ready;
    },
    state: async () => {
      calls.push("state");
      return inputs.hangState ? new Promise<FreeState>(() => undefined) : inputs.state;
    },
    beforeApply: async () => {
      calls.push("save");
      if (scenario.saveFails) throw new Error("disk full");
    },
    apply: async () => {
      calls.push("apply");
      if (inputs.applyError !== undefined) throw new Error(inputs.applyError);
    },
  });
  const snapshots = [];
  try {
    for (const step of scenario.steps) {
      let tick: boolean | undefined;
      if ("patch" in step) Object.assign(inputs, step.patch);
      if ("set" in step) waiter.set(step.set);
      if ("tick" in step) tick = await waiter.tick();
      if ("overlap" in step) {
        const first = waiter.tick();
        tick = await waiter.tick();
        await first;
      }
      if ("fail" in step) waiter.applyFailed(step.fail);
      if ("stop" in step) waiter.stop();
      if ("set" in step && step.set && (inputs.hangAvailable || inputs.hangState)) await delay(20);
      await settle();
      snapshots.push({ ...(tick === undefined ? {} : { tick }), status: waiter.status(), draining: drain.pending, calls: calls.splice(0) });
    }
    return snapshots;
  } finally {
    waiter.stop();
  }
}

test("install_when_free Rust identity", async () => {
  const originalZone = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    const cases: unknown[] = [{ op: "constants", expected: [GIVE_UP_MS, RETRY_AFTER_FAIL_MS, OFFER_INSTALL_TOOL] }];
    for (const input of [
      { "שיחה": { status: "running", since: 1 }, "9": { status: "running" }, "2": { status: "running" }, wait: { status: "waiting" } },
      {}, [], [{ status: "running" }, false], { bad: 3 }, { bad: null }, null, "שיחה", 1,
    ]) {
      cases.push({ op: "blocking", input, expected: await result(() => blockingChats(input as unknown as Record<string, ChatActivity>)) });
    }
    for (const input of [
      idle, { ...idle, gameMode: true }, { chats: 1 }, { selfWork: true }, { downloads: 2 }, { updating: true },
      { study: 1 }, { engineBusy: 1 }, { engineBusy: 2, agentTask: "משימה", gameMode: true }, { localRuns: 1 }, { lead: true },
      { chats: 1, selfWork: true, downloads: 2, updating: true, study: -1, agentTask: "משימה", engineBusy: 1, localRuns: 1, lead: true },
      {}, [], null, "עסוק", { chats: "0x10", downloads: [2], selfWork: [], updating: "לא", study: 0 },
      { chats: "שתיים", downloads: -1, localRuns: 0, agentTask: "" },
    ]) {
      const state = input as unknown as FreeState;
      cases.push({ op: "busy", input, expected: await result(() => busyReasons(state)) });
      cases.push({ op: "free", input, expected: await result(() => isFree(state)) });
    }
    for (const [zone, now, offset, transition, after] of [
      ["UTC", start, 0, 0, 0],
      ["UTC", -1, 0, 0, 0],
      ["Asia/Kathmandu", start, 345 * 60_000, 0, 345 * 60_000],
      ["America/Sao_Paulo", Date.UTC(2018, 10, 3, 12), -3 * 3_600_000, Date.UTC(2018, 10, 4, 3), -2 * 3_600_000],
    ] as const) {
      process.env.TZ = zone;
      cases.push({ op: "nextDay", now, offset, transition, after, expected: nextDay(now) });
    }
    process.env.TZ = "UTC";
    for (const sequence of [
      [[start, false, true], [start, true, false], [start + GIVE_UP_MS - 1, true, false],
        [start + GIVE_UP_MS, true, false], [nextDay(start) - 1, true, true], [nextDay(start), true, true]],
      [[0, true, false, 10], [9, false, false, 10], [10, true, false, 0], [11, false, false, 0]],
      [[0, true, false, 10], [9, true, true, 10], [10, true, false, 10]],
    ] satisfies Array<Array<[number, boolean, boolean, number?]>>) {
      const memory: WaitMemory = {};
      cases.push({ op: "wait", sequence, expected: sequence.map(([now, ready, free, limit]) => {
        const step = waitStep(memory, now, ready, free, limit);
        return { step, waitingSince: memory.waitingSince, gaveUpUntil: memory.gaveUpUntil };
      }) });
    }
    const tool = offerInstallTool(async (id) => {
      if (id === "vision-model") throw new Error("unavailable");
      return id === "ffmpeg";
    });
    const ctx = { signal: new AbortController().signal } as Parameters<typeof tool.run>[1];
    cases.push({ op: "catalog", expected: INSTALLABLES });
    cases.push({ op: "tool", expected: { risk: tool.risk, spec: tool.spec } });
    for (const input of [
      { id: "image-model", why: "צריך תמונה" }, { id: "ffmpeg" }, { id: "vision-model" },
      { id: "sound-editor" }, { id: "dep-fsrs" }, { id: "../etc" }, { id: "עברית" },
      { id: "" }, { id: 1 }, { id: ["ffmpeg"] }, {}, null, "ffmpeg",
    ]) {
      cases.push({ op: "offer", input, expected: await result(() => tool.run(input as Record<string, unknown>, ctx)) });
    }
    for (const scenario of scenarios) cases.push({ op: "waiter", start, scenario, expected: await trace(scenario) });

    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("install_when_free", cases);
    assert.deepEqual(readGolden("install_when_free").map((row: unknown) => JSON.stringify(row)),
      cases.map((row) => JSON.stringify(row)));
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});
