/** Golden cases for night_self_check.rs (UA5.6): night-self-check.ts. Made-up data only; run with TZ=UTC. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NightSelfCheck, type NightSelfCheckDeps } from "../../../packages/core/src/night-self-check.js";
import { writeGolden } from "../golden.mjs";

if (new Date().getTimezoneOffset() !== 0) throw new Error("Run with TZ=UTC.");
const cases: unknown[] = [];
const HOUR = 3_600_000;
const NIGHT = Date.parse("2026-03-10T01:00:00.000Z");

type Task = Record<string, unknown>;
interface World {
  now: number;
  enabled?: boolean;
  tasks?: Task[];
  tasksFail?: string;
  workList?: string;
  idle?: boolean | "fails";
  open?: string[];
  sensitive?: string[];
  research?: string[];
  fail?: string[];
  restore?: boolean;
  release?: string[] | "fails";
}
type Op = Partial<World> & { op: "tick" | "report" };

const task = (id: string, over: Task = {}): Task => ({ id, title: `Task ${id}`, goal: "", status: "waiting", runBy: "antigravity", addedAt: NIGHT - 2 * HOUR, ...over });
const list = "## 10 – speed\n- ⬜ Make the board open quickly. More.\n- 🟨 cat 0a: a partly done thing here\n- ✅ Done: r-20260301-7\n";

const scripts: Array<{ saved?: string; hasFile?: boolean; ops: Op[] }> = [];
const one = (world: Partial<World>) => scripts.push({ ops: [{ now: NIGHT, ...world, op: "tick" }, { op: "report" }] });

// The window and the switch.
for (const hour of ["22:59", "23:00", "03:00", "07:59", "08:00", "12:00"]) one({ now: Date.parse(`2026-03-10T${hour}:00.000Z`), idle: true, tasks: [task("t1")] });
one({ enabled: false, idle: true, tasks: [task("t1")] });
one({ tasksFail: "no inbox".repeat(30) });
one({ tasks: [] });

// Who takes a blocked task.
const blocked = [task("q1", { status: "deferred-quota", runBy: "codex", retryAt: NIGHT + HOUR }), task("s1", { runBy: "opus" }), task("a1"), task("g1", { status: "deferred-quota", runBy: "opencode", retryAt: NIGHT + HOUR, kind: "research" })];
const providers = ["claude", "opencode", "gemini-code", "codex", "gemini", "local", "ghostcli"];
for (const idle of [true, false, "fails"] as const) {
  for (const open of [[], providers, ["gemini"], ["claude"], ["ghostcli", "local"], ["gemini-code"]]) {
    for (const sensitive of [[], ["q1", "a1", "g1", "s1"]]) one({ idle, open, sensitive, tasks: blocked });
  }
}
one({ idle: false, open: ["gemini"], research: ["q1", "a1"], tasks: blocked });
one({ idle: false, open: ["local"], now: Date.parse("2026-03-10T07:59:00.000Z"), tasks: blocked });
one({ idle: true, open: providers, fail: ["startOnClaude", "moveTo"], tasks: blocked });
one({ idle: false, open: providers, tasks: Array.from({ length: 9 }, (_, i) => task(`m${i}`, { status: "deferred-quota", runBy: "codex", retryAt: NIGHT + HOUR })) });
one({ idle: false, open: providers, tasks: [task("n1", { retryAt: NIGHT - 1, status: "deferred-quota", runBy: "codex" }), task("n2", { addedAt: NIGHT - 40 * 60_000 }), task("n3", { addedAt: undefined }), task("n4", { runBy: "claude" }), task("n5", { status: "running" })] });

// The categories decide the order.
const categories = [
  task("c1", { title: "Make a thing", addedAt: NIGHT - 5 * HOUR }),
  task("c2", { title: "10 – faster", addedAt: NIGHT - 4 * HOUR }),
  task("c3", { title: "cat 0a2: autonomy", addedAt: NIGHT - HOUR }),
  task("c4", { title: "0a - also", addedAt: NIGHT - 3 * HOUR }),
  task("c5", { title: "4: shown", category: "0b", categoryManual: true }),
  task("c6", { title: "plain", category: "editors" }),
  task("c7", { title: "plain words", goal: "the watch approvals" }),
  task("c8", { title: "plain", category: "nothing", source: "research queue" }),
];
for (let i = 0; i < categories.length; i++) one({ idle: true, tasks: categories.slice(i) });
one({ idle: true, open: providers, tasks: categories });

// Failed on a test approval, once.
const failed = [
  task("f1", { status: "failed", note: "The test command was not allowed" }),
  task("f2", { status: "failed", lastFail: { note: "approval needed for CHECK" }, note: "" }),
  task("f3", { status: "failed", note: "denied" }),
  task("f4", { status: "failed", note: "tests failed" }),
  task("f5", { status: "partial", note: "permission to test", endedAt: NIGHT - HOUR }),
];
scripts.push({ hasFile: true, ops: [{ now: NIGHT, tasks: failed, op: "tick" }, { op: "tick" }, { op: "report" }] });
one({ fail: ["rerun"], tasks: failed });

// Vanished tasks and stuck agents.
for (const restore of [true, false]) {
  scripts.push({ ops: [{ now: NIGHT, restore, idle: false, tasks: [task("v1"), task("v2", { status: "done" }), task("v3")], op: "tick" }, { tasks: [], op: "tick" }, { tasks: [task("v1")], op: "tick" }, { tasks: [], op: "tick" }, { op: "report" }] });
}
scripts.push({ ops: [{ now: NIGHT, restore: true, fail: ["restore"], tasks: [task("v1")], op: "tick" }, { tasks: [], op: "tick" }, { op: "report" }] });
for (const release of [["run 1", "run 2", "x".repeat(300), "4", "5", "6"], "fails"] as const) one({ release: release as never, tasks: [] });

// The summary.
const board = [
  task("w1", { title: "cat 10: Make the board open quickly.", status: "running" }),
  task("w2", { title: "cat 0a: a partly done thing here", status: "queued" }),
  task("w3", { goal: "see w-unknown", title: "no category here" , status: "running" }),
  task("r-20260301-7", { title: "named by the list" }),
  task("r-20260301-70", { title: "not named", status: "failed", endedAt: NIGHT - HOUR, note: "  two\n\nlines ".repeat(30) }),
  task("p1", { status: "partial", addedAt: NIGHT - 13 * HOUR }),
  task("p2", { status: "partial", endedAt: NIGHT - 12 * HOUR, lastFail: { note: "why" }, note: undefined, title: "t".repeat(90) }),
  ...Array.from({ length: 14 }, (_, i) => task(`z${i}`, { status: "failed", note: undefined, endedAt: NIGHT })),
];
for (const workList of [undefined, "", "no items", list]) scripts.push({ ops: [{ now: NIGHT, workList, tasks: board, op: "report" }] });
scripts.push({ ops: [{ now: NIGHT, enabled: false, op: "report" }] });
// An older file: old and unreadable actions are left out, and the list stays at 200.
const old = JSON.stringify({ actions: [null, { at: "x" }, ...Array.from({ length: 205 }, (_, i) => ({ at: NIGHT - 13 * HOUR + i * 4 * 60_000, kind: ["started", "moved", "failed"][i % 3], text: `old ${i}` }))], reran: ["f1", 3, "f1"] });
scripts.push({ saved: old, hasFile: true, ops: [{ now: NIGHT, tasks: failed, op: "tick" }, { op: "report" }] });

const dir = mkdtempSync(join(tmpdir(), "kesher-night-"));
let n = 0;
for (const script of scripts) {
  let world: World = { now: NIGHT };
  const log: unknown[] = [];
  const file = join(dir, `night-${n++}.json`);
  if (script.saved !== undefined) writeFileSync(file, script.saved);
  const call = async (name: string, ...args: unknown[]) => {
    log.push([name, ...args]);
    if (world.fail?.includes(name)) throw new Error(`${name} refused ${"!".repeat(150)}`);
  };
  const id = (t: { id: string }) => t.id;
  const deps = (): NightSelfCheckDeps => ({
    ...(script.hasFile ? { file } : {}),
    now: () => world.now,
    enabled: () => world.enabled !== false,
    tasks: async () => {
      if (world.tasksFail) throw new Error(world.tasksFail);
      return (world.tasks ?? []) as never;
    },
    workList: async () => world.workList,
    claudeIdle: async () => {
      if (world.idle === "fails") throw new Error("x");
      return world.idle === true;
    },
    startOnClaude: (i, why) => call("startOnClaude", i, why),
    moveTo: (i, to, why) => call("moveTo", i, to, why),
    providerOpen: (_, to) => world.open?.includes(to) === true,
    rerun: (i) => call("rerun", i),
    ...(script.ops[0]!.restore ? { restore: (t: { id: string }) => call("restore", t.id) } : {}),
    ...(script.ops[0]!.release ? { releaseBusy: async () => (world.release === "fails" ? Promise.reject(new Error("x")) : (world.release as string[])) } : {}),
    sensitive: (t) => world.sensitive?.includes(id(t)) === true,
    ...(script.ops[0]!.research ? { research: (t: { id: string }) => world.research?.includes(t.id) === true } : {}),
  });
  const night = new NightSelfCheck(deps());
  const out: unknown[] = [];
  for (const { op, ...change } of script.ops) {
    world = { ...world, ...change };
    out.push(op === "tick" ? await night.tick() : await night.report());
  }
  await (night as unknown as { saving?: Promise<void> }).saving;
  let saved: string | null = null;
  if (script.hasFile) saved = readFileSync(file, "utf8");
  cases.push({ fn: "night", in: script, out: { out, log, list: night.list().length, saved } });
}
rmSync(dir, { recursive: true, force: true });
writeGolden("night-self-check", cases);
