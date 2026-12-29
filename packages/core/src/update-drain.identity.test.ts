import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { UpdateWaitFacts } from "@kesher/shared";
import { updateWaitsOf } from "@kesher/shared";
// @ts-expect-error The golden helper is plain JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { localRuns } from "./local-runs.js";
import type { KesherServices } from "./services.js";
import { DRAIN_NOTE, DRAIN_NOTIFY_MS, INSTALL_CODE_MS, UpdateDrain } from "./update-drain.js";
import { freeStateOf, readUpdateFacts, readUpdateWaits } from "./update-waits.js";

/** What the services answered (made-up data); the Rust port reads the same object. */
type Readings = Record<string, unknown>;

const none: Readings = { activity: {}, titles: {}, run: null, jobs: [], agent: null, leadHold: "none", workerHost: false, downloads: [], updating: false, study: 0, localRuns: [] };
const NOW = 1_700_000_000_000;
const CODE_LENGTH = 32;

let current: Readings = none;
mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ run: current.run })));
mock.method(localRuns, "active", () => current.localRuns as never);

function services(r: Readings): KesherServices {
  const jobs = r.jobs as Array<{ key: string; startedAt: string }>;
  const fake = {
    conversations: { activitySince: () => r.activity, jobs: () => ({ running: async () => jobs }) },
    library: { summary: (id: string) => ((r.titles as Record<string, string>)[id] !== undefined ? { title: (r.titles as Record<string, string>)[id] } : undefined) },
    config: { port: 1 },
    taskInbox: r.agent ? { runningTask: () => r.agent } : undefined,
    leadSession: { hold: () => r.leadHold, last: () => r.leadSeen },
    workerHost: r.workerHost ? {} : undefined,
    downloads: { list: () => r.downloads },
    updater: { status: () => ({ running: r.updating }) },
    studyBusy: () => r.study,
  };
  return fake as unknown as KesherServices;
}

/** Runs the drain steps; `make` stores a code (its length is recorded), `use` tries one of the named guesses. */
function drainSteps(steps: Array<Record<string, unknown>>): unknown[] {
  let t = 0;
  const d = new UpdateDrain(() => t);
  let last = "";
  return steps.map((s) => {
    switch (s.op) {
      case "at": t = s.t as number; return null;
      case "begin": d.begin(); return null;
      case "end": d.end(s.keep === true); return null;
      case "pending": return d.pending;
      case "elapsed": return d.elapsedMs;
      case "notice": return d.takeLongNotice();
      case "make": last = d.makeCode(); return last.length;
      case "use": {
        const guess: Record<string, string> = { last, same: "x".repeat(last.length), drop: last.slice(1), empty: "", hebrew: "שלום" };
        return d.useCode(guess[s.which as string] as string);
      }
      default: throw new Error(`unknown step ${String(s.op)}`);
    }
  });
}

const sample: Readings = {
  activity: { alpha: { status: "running", since: 5, model: "claude-fable-5.2" }, beta: { status: "waiting", since: 3 }, gamma: { status: "running" }, delta: { status: "running", model: "" } },
  titles: { alpha: "  GhostCLI ·   Usage\n page ", beta: "צ'אט בעברית", delta: "" },
  run: { status: "running", goal: "תקן את העדכון" },
  jobs: [{ key: "unreal-compile:C:\\p", startedAt: "2026-12-01T10:00:00Z" }, { key: "unreal-package:C:\\p:android", startedAt: "2026-12-01T10:00:00.123Z" }, { key: "night:build", startedAt: "not a date" }, { key: "release", startedAt: "1970-01-01T00:00:00Z" }],
  agent: { id: "t1", title: "משימה" },
  leadHold: "capped",
  leadSeen: 42,
  workerHost: true,
  downloads: [{ id: "d1", label: "model.gguf", status: "downloading" }, { id: "d2", label: "x", status: "queued" }, { id: "d3", label: "done", status: "completed" }],
  updating: true,
  study: 2,
  localRuns: [{ kind: "music", since: 7 }, { kind: "3d" }],
};

const many: Readings = {
  ...none,
  activity: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`c${i}`, { status: i % 3 === 0 ? "waiting" : "running", since: i }])),
  downloads: Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, label: `file ${i}`, status: "queued" })),
  jobs: Array.from({ length: 10 }, (_, i) => ({ key: `pack${i}:x`, startedAt: "2026-12-01T00:00:00Z" })),
  localRuns: Array.from({ length: 9 }, (_, i) => ({ kind: "image", since: i })),
  titles: { c1: "x".repeat(100), c2: "ש".repeat(81), c3: "a\u00a0\u3000b\u0085c" },
};

const facts = (extra: Partial<UpdateWaitFacts>): UpdateWaitFacts => ({ chats: [], downloads: [], updating: false, study: 0, engineBusy: 0, builds: [], ...extra });
const factCases: UpdateWaitFacts[] = [
  facts({}),
  facts({ chats: [{ name: "a", status: "waiting" }, { id: "c/1", name: "b", status: "running", since: 0, model: "m" }] }),
  facts({ selfWork: {} }),
  facts({ selfWork: { goal: "   ", ownProcess: true } }),
  facts({ selfWork: { goal: "  שלום  עולם  " } }),
  facts({ agentTask: { title: "T" }, study: 1, engineBusy: 3, updating: true }),
  facts({ localRuns: [{ kind: "video", since: 1 }], lead: { lastSeen: 9 } }),
  facts({ lead: { lastSeen: 9, capped: true } }),
  facts({ builds: [{ key: "pack:1", since: 4 }, { key: "" }] }),
  facts({ chats: [{ name: "", status: "running" }] }),
];

const cases: unknown[] = [];
cases.push({ fn: "consts", in: null, out: { notifyMs: DRAIN_NOTIFY_MS, installMs: INSTALL_CODE_MS, note: DRAIN_NOTE } });
const drains: Array<Array<Record<string, unknown>>> = [
  [{ op: "pending" }, { op: "elapsed" }, { op: "notice" }, { op: "begin" }, { op: "at", t: 1000 }, { op: "begin" }, { op: "elapsed" }, { op: "notice" }, { op: "at", t: DRAIN_NOTIFY_MS }, { op: "notice" }, { op: "at", t: DRAIN_NOTIFY_MS + 1 }, { op: "notice" }, { op: "notice" }, { op: "make" }, { op: "use", which: "same" }, { op: "use", which: "last" }, { op: "use", which: "last" }, { op: "make" }, { op: "use", which: "drop" }, { op: "use", which: "last" }, { op: "use", which: "last" }, { op: "end" }, { op: "pending" }, { op: "elapsed" }],
  [{ op: "begin" }, { op: "make" }, { op: "at", t: 10 * 24 * 3600_000 }, { op: "use", which: "last" }, { op: "use", which: "last" }],
  [{ op: "begin" }, { op: "make" }, { op: "end", keep: true }, { op: "pending" }, { op: "use", which: "last" }],
  [{ op: "make" }, { op: "end" }, { op: "use", which: "last" }],
  [{ op: "make" }, { op: "at", t: INSTALL_CODE_MS - 1 }, { op: "use", which: "last" }, { op: "make" }, { op: "at", t: 2 * INSTALL_CODE_MS }, { op: "use", which: "last" }],
  [{ op: "use", which: "empty" }, { op: "make" }, { op: "use", which: "empty" }, { op: "use", which: "hebrew" }, { op: "use", which: "last" }],
  [{ op: "begin" }, { op: "at", t: DRAIN_NOTIFY_MS + 5 }, { op: "notice" }, { op: "end" }, { op: "notice" }, { op: "begin" }, { op: "at", t: 2 * DRAIN_NOTIFY_MS + 10 }, { op: "notice" }],
];
for (const steps of drains) cases.push({ fn: "drain", in: steps, out: drainSteps(steps) });
for (const f of factCases) {
  const input = JSON.parse(JSON.stringify(f));
  cases.push({ fn: "free", in: input, out: freeStateOf(f) });
  cases.push({ fn: "waits", in: { facts: input, now: 10 }, out: updateWaitsOf(f, 10) });
}
cases.push({ fn: "free", in: {}, out: freeStateOf({} as UpdateWaitFacts) });
const readingCases: Readings[] = [none, sample, many, { ...none, activity: { z: { status: "waiting" } } }, { ...none, leadHold: "active" }, { ...none, leadHold: "active", leadSeen: 1 }, { ...none, run: { status: "idle", goal: "g" } }, { ...none, run: { status: "running" }, workerHost: false }, { ...none, agent: null, study: 0, jobs: [{ key: "unreal-compile:a" }, { key: "unreal-compile:b", startedAt: "2026-12-01T10:00:00Z" }] }];
for (const r of readingCases) {
  current = r;
  const input = JSON.parse(JSON.stringify(r));
  cases.push({ fn: "facts", in: input, out: await readUpdateFacts(services(r)) });
  const dateNow = mock.method(Date, "now", () => NOW);
  const waits = await readUpdateWaits(services(r));
  dateNow.mock.restore();
  cases.push({ fn: "readWaits", in: { readings: input, now: NOW }, out: waits });
}

test("update drain and update waits: Rust golden", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("update_drain", cases);
  const golden = readGolden("update_drain") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i}`));
});
