/** The cases resume_board.rs and resume_sources.rs replay. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { chatKindForTool, isResumeItem, ResumeBoard } from "./resume-board.js";
import { chatResumeSource, engineSyncResumeSource, helperResumeSource, inboxResumeSource, selfWorkResumeSource } from "./resume-sources.js";

const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);

/** Everything the fake areas answer; an op's `set` replaces parts of it. */
interface World {
  working: string[];
  tools: Record<string, string>;
  interrupted: Array<{ id: string; at: string; why?: "stuck"; minutes?: number }> | null;
  resumeOk: boolean;
  titles: Record<string, string>;
  skip: string | null;
  resumed: Array<{ id: string; chatId: string; title: string }>;
  states: Record<string, string>;
  running: { id: string; title: string } | null;
  statuses: Record<string, string> | null;
  self: { status: string; goal: string } | null;
  syncs: Array<{ engine: "unreal" | "unity"; project: string }>;
  waiting: number;
}

const world = (): World => ({
  working: ["c1", "c2", "sw"], tools: { c1: "generate_image", c2: "" }, interrupted: [{ id: "c3", at: "2026-12-14T07:00:00.000Z" }, { id: "c4", at: "2026-12-14T07:30:00.000Z", why: "stuck", minutes: 40 }, { id: "c5", at: "2026-12-14T06:00:00.000Z", why: "stuck" }, { id: "sw", at: "2026-12-14T07:00:00.000Z" }, { id: "c1", at: "2026-12-14T07:45:00.000Z" }],
  resumeOk: true, titles: { c1: "תמונה של הר", c3: "t".repeat(250) }, skip: "sw",
  resumed: [{ id: "h1", chatId: "c9", title: "look up" }, { id: "h2", chatId: "c9", title: "gone" }], states: { h1: "running", h2: "done" },
  running: { id: "in-1", title: "Fix it" }, statuses: { "in-1": "failed" }, self: { status: "running", goal: "Tidy the docs\nsecond line" },
  syncs: [{ engine: "unreal", project: "My Game" }, { engine: "unity", project: "C:\\work\\Forest\\" }], waiting: 2,
});

async function run(root: string, n: number, start: string | null, ops: Array<Record<string, unknown>>): Promise<unknown> {
  const file = join(root, `r${n}.json`);
  if (start !== null) writeFileSync(file, start);
  const w = world();
  let calls: unknown[] = [];
  const board = new ResumeBoard(file);
  board.add("chat", chatResumeSource({
    working: () => w.working, runningTool: (id) => w.tools[id], title: (id) => w.titles[id], skip: () => w.skip ?? undefined,
    interrupted: async () => { if (!w.interrupted) throw new Error("no list"); return w.interrupted; },
    resume: async (id, dismiss) => { calls.push(["resume", id, dismiss]); return w.resumeOk; },
  }));
  board.add("helper", helperResumeSource({ resumed: () => w.resumed, state: (id) => w.states[id], stop: (id) => { calls.push(["stop-helper", id]); return true; } }));
  board.add("inbox", inboxResumeSource({
    running: () => w.running ?? undefined, status: async (id) => { if (!w.statuses) throw new Error("no"); return w.statuses[id]; },
    runHere: async (id) => calls.push(["run", id]), ask: async (id) => calls.push(["ask", id]),
  }));
  board.add("self-work", selfWorkResumeSource({ current: () => w.self ?? undefined, resume: async () => calls.push(["resume-self"]), stop: async () => calls.push(["stop-self"]) }));
  board.add("engine-sync", engineSyncResumeSource({ running: async () => w.syncs, waiting: async () => w.waiting, sync: async (engine, project) => calls.push(["sync", engine, project]) }));
  const steps = [];
  let minute = 0;
  for (const o of ops) {
    calls = [];
    Object.assign(w, o.set ?? {});
    mock.timers.setTime(T0 + ++minute * 60_000);
    let value: unknown = null;
    if (o.op === "save") value = await board.save(o.reason as never);
    else if (o.op === "list") value = await board.list();
    else if (o.op === "push") await board.push(o.item as never);
    else if (o.op === "drop-waiting") value = await board.dropWaiting();
    else value = await board.act(o.id as string, o.op as never, { local: o.local === true }).catch((e: Error) => e.message);
    steps.push({ ...o, now: T0 + minute * 60_000, value, calls, file: existsSync(file) ? readFileSync(file, "utf8") : null });
  }
  return { fn: "board", start, world: world(), steps };
}

async function cases(): Promise<unknown[]> {
  const root = mkdtempSync(join(tmpdir(), "kr-"));
  mock.timers.enable({ apis: ["Date"], now: T0 });
  try {
    const out: unknown[] = [];
    const good = { id: "chat:x", source: "chat", kind: "render", title: "t", at: "2026-12-13T00:00:00.000Z", auto: false, ref: "c1" };
    const items = [good, { ...good, link: "#/c/x", detail: "d" }, { ...good, link: "http://x" }, { ...good, kind: "nope" }, { ...good, title: "" }, { ...good, title: "a".repeat(301) }, { ...good, auto: 1 }, { ...good, detail: null }, { ...good, ref: "r".repeat(1001) }, null, 3, [], {}];
    out.push({ fn: "items", items, value: items.map((i) => isResumeItem(i)) });
    const tools = [null, "", "render_timeline", "unity_build_game", "Generate_Image", "comfy_run", "make_3d", "text_to_3d", "read_file", "my_generate_x", "export_video", "speech_to_text", "pbr"];
    out.push({ fn: "kinds", tools, value: tools.map((t) => chatKindForTool(t ?? undefined)) });
    const saved = JSON.stringify({ reason: "update", at: "2026-12-13T20:00:00.000Z", items: [
      { id: "chat:c3", source: "chat", kind: "media", title: "was drawing", detail: "generate_image", at: "2026-12-13T19:00:00.000Z", auto: false, link: "#/c/c3", ref: "c3" },
      { id: "self-work:run", source: "self-work", kind: "self-work", title: "Tidy", at: "2026-12-13T19:00:00.000Z", auto: false, ref: "run" },
      { id: "old:1", source: "gone-area", kind: "download", title: "a file", at: "2026-12-13T18:00:00.000Z", auto: true, ref: "1", extra: 5 },
      { bad: true },
    ] });
    out.push(await run(root, 1, null, [{ op: "save", reason: "shutdown" }, { op: "list" }, { op: "continue", id: "inbox:in-1", local: false }, { op: "save", reason: "restart" }]));
    out.push(await run(root, 2, saved, [
      { op: "list" }, { op: "continue", id: "chat:c3", set: { resumeOk: false } }, { op: "continue", id: "chat:c3", set: { resumeOk: true } }, { op: "drop", id: "chat:c4" }, { op: "continue", id: "helper:h1" }, { op: "drop", id: "self-work:run" },
      { op: "continue", id: "nothing" }, { op: "continue", id: "old:1" }, { op: "push", item: { ...good, id: "inbox:p", source: "inbox", ref: "p" } }, { op: "push", item: { ...good, source: "unknown" } }, { op: "push", item: { ...good, title: "" } },
      { op: "list", set: { statuses: { p: "waiting" }, interrupted: null, waiting: 0, states: {} } }, { op: "list", set: { statuses: null } }, { op: "drop-waiting" },
    ]));
    out.push(await run(root, 3, "{broken", [{ op: "save", reason: "update" }, { op: "continue", id: "engine-sync:unreal:My Game" }, { op: "continue", id: "inbox:in-1", local: true }, { op: "continue", id: "self-work:run" }, { op: "list", set: { self: { status: "done", goal: "" } } }, { op: "continue", id: "self-work:run" }]));
    out.push(await run(root, 4, "null", [{ op: "list", set: { self: { status: "waiting", goal: "" }, interrupted: null } }, { op: "save", reason: "update" }, { op: "drop", id: "self-work:run" }]));
    out.push(await run(root, 5, JSON.stringify({ reason: "nap", at: 5, items: "no" }), [{ op: "list", set: { interrupted: [], resumed: [] } }, { op: "drop-waiting" }]));
    return out;
  } finally {
    mock.timers.reset();
    rmSync(root, { recursive: true, force: true });
  }
}

test("resume board and sources Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("resume_board", c);
  assert.deepEqual(readGolden("resume_board").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
