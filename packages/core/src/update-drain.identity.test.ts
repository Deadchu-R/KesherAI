/**
 * The identity cases of update-drain.ts and update-waits.ts for the Rust port (update_drain.rs): the TypeScript's
 * answers are written to a fixture (KESHER_GOLDEN_WRITE=1) and compared with it on every run.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { localRuns } from "./local-runs.js";
import type { KesherServices } from "./services.js";
import { DRAIN_NOTE, DRAIN_NOTIFY_MS, INSTALL_CODE_MS, UpdateDrain } from "./update-drain.js";
import { freeStateOf, readUpdateFacts, readUpdateWaits } from "./update-waits.js";

const NOW = 1_700_000_000_000;

interface Input {
  activity?: Array<{ id: string; title?: string; status: string; since: number; model?: string }>;
  run?: { status?: string; goal?: string } | null;
  workerHost?: boolean;
  downloads?: Array<{ id: string; label: string; status: string }>;
  updating?: boolean;
  study?: number;
  agentTask?: { id: string; title: string };
  jobs?: Array<{ key: string; startedAt: string }>;
  localRuns?: string[];
  leadHold?: "none" | "holds" | "capped";
  leadSeen?: number;
}

const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

const INPUTS: Input[] = [
  {},
  {
    activity: [
      { id: "c_wait", status: "waiting", since: 5 },
      { id: "c_work", title: "  בדיקה   של\nהעדכון  ", status: "running", since: 6, model: "made-up" },
    ],
    run: { status: "running", goal: "goal" },
    downloads: [{ id: "d1", label: "model", status: "queued" }, { id: "d2", label: "done", status: "done" }],
    updating: true,
    study: 2,
    agentTask: { id: "t1", title: "task" },
    jobs: [{ key: "unreal-compile:a", startedAt: "2026-01-01T00:00:00.000Z" }, { key: "package:b", startedAt: "2026-01-01T00:00:00.000Z" }, { key: "night", startedAt: "" }],
    localRuns: ["image", "3d"],
    leadHold: "holds",
    leadSeen: 7,
  },
  { run: { status: "running", goal: "" }, workerHost: true, leadHold: "capped", leadSeen: 8 },
  { run: { status: "done" }, leadHold: "none", leadSeen: 9 },
  { run: { status: "running", goal: "   " }, leadHold: "holds" },
  {
    activity: many(12, (i) => ({ id: `c${i}`, title: "א".repeat(100), status: i % 3 ? "running" : "waiting", since: i })),
    downloads: many(10, (i) => ({ id: `d${i}`, label: "x".repeat(80 + i), status: "downloading" })),
    jobs: many(9, (i) => ({ key: `k${i}:v`, startedAt: "bad" })),
  },
];

/** What the TypeScript answers for one input, through fake services. */
async function answer(port: number, input: Input, setRun: (run: unknown) => void): Promise<unknown> {
  setRun(input.run ?? null);
  const s = {
    config: { port },
    conversations: {
      activitySince: () => Object.fromEntries((input.activity ?? []).map((a) => [a.id, { status: a.status, since: a.since, model: a.model }])),
      jobs: () => ({ running: async () => input.jobs ?? [] }),
    },
    library: { summary: (id: string) => ({ title: input.activity?.find((a) => a.id === id)?.title }) },
    workerHost: input.workerHost ? {} : undefined,
    downloads: { list: () => input.downloads ?? [] },
    updater: { status: () => ({ running: input.updating ?? false }) },
    studyBusy: () => input.study ?? 0,
    taskInbox: { runningTask: () => input.agentTask },
    leadSession: input.leadHold ? { hold: () => input.leadHold, last: () => input.leadSeen } : undefined,
  } as unknown as KesherServices;
  const release: Array<() => void> = [];
  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    const runs = (input.localRuns ?? []).map((kind) => localRuns.track(kind as "image", "test", () => new Promise<void>((done) => release.push(done))));
    // `localRuns` took its clock when it was made, so the times it holds are replaced by the fixed one.
    const facts = await readUpdateFacts(s);
    facts.localRuns = facts.localRuns?.map((r) => ({ kind: r.kind, since: NOW }));
    const waits = await readUpdateWaits(s);
    for (const item of waits.items) if (item.kind === "local-run") item.since = NOW;
    for (const done of release) done();
    await Promise.all(runs);
    return { facts, free: freeStateOf(facts), waits };
  } finally {
    Date.now = realNow;
  }
}

/** The drain's answers to one list of steps with a fake clock. */
function drainCase(): unknown {
  let now = 1000;
  const d = new UpdateDrain(() => now);
  const out: unknown[] = [[d.pending, d.elapsedMs, d.takeLongNotice(), d.useCode("")]];
  d.begin();
  now += DRAIN_NOTIFY_MS - 1;
  d.begin();
  out.push([d.pending, d.elapsedMs, d.takeLongNotice()]);
  now += 1;
  out.push([d.takeLongNotice(), d.takeLongNotice()]);
  let code = d.makeCode();
  out.push([code.length, d.useCode("wrong"), d.useCode("א".repeat(32))]);
  d.end(true);
  out.push([d.pending, d.useCode(code), d.useCode(code)]);
  code = d.makeCode();
  d.end();
  out.push([d.useCode(code)]);
  code = d.makeCode();
  now += INSTALL_CODE_MS;
  out.push([d.useCode(code)]);
  return { note: DRAIN_NOTE, notify: DRAIN_NOTIFY_MS, install: INSTALL_CODE_MS, steps: out };
}

test("the update drain's cases match the fixture", async () => {
  let run: unknown = null;
  const server = createServer((_req, res) => res.end(JSON.stringify({ run })));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const cases: unknown[] = [{ drain: drainCase() }];
  try {
    for (const input of INPUTS) cases.push({ input, out: await answer(port, input, (r) => (run = r)) });
  } finally {
    server.closeAllConnections();
    server.close();
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("update_drain", cases);
  assert.deepEqual(readGolden("update_drain").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
