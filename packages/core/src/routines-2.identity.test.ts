import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { awaitRoutineChat, DEFAULT_ROUTINES, routineChatLook, type RoutineChatLook, type RoutineDeps, Routines } from "./routines.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

process.env.TZ = "UTC";

const T = Date.UTC(2026, 11, 28, 10, 30);
const M = 60_000;
const H = 60 * M;

/** What the made-up app answers in one step. */
interface Step {
  op: "list" | "save" | "remove" | "tick" | "run" | "download";
  at: number;
  arg?: unknown;
  extra?: string;
  result?: { ok: boolean; message: string; link: string };
  fail?: string;
  busy?: boolean;
  draining?: boolean;
  held?: boolean;
  page?: string;
  pageFail?: string;
}
interface Script {
  file?: string;
  defaults?: boolean;
  /** The app has no self-work, inbox or digest. */
  bare?: boolean;
  steps: Step[];
}

const prompt = (o: Record<string, unknown> = {}) => ({ type: "prompt", prompt: "Look at the made-up list", ...o });
const daily = { kind: "daily", time: "11:00" };
const saved = (o: Record<string, unknown>) => ({ name: "Made up", schedule: daily, action: prompt(), ...o });
const stored = (id: string, action: unknown, schedule: unknown = daily, o: Record<string, unknown> = {}) => ({ id, name: `R ${id}`, enabled: true, notify: true, schedule, action, ...o });
const file = (...list: unknown[]) => JSON.stringify(list);

const BAD: Record<string, unknown>[] = [
  saved({ name: "  " }), saved({ schedule: { kind: "daily", time: "24:00" } }), saved({ schedule: { kind: "daily", time: "8:5" } }), saved({ schedule: { kind: "every", minutes: 4 } }), saved({ action: prompt({ prompt: " " }) }),
  saved({ action: { type: "pipeline", pipelineId: "" } }), saved({ action: { type: "self-work", hours: 25 } }), saved({ action: { type: "self-work", hours: 1, repo: "" } }), saved({ action: { type: "self-work", hours: 1, goal: 5 } }),
  saved({ action: { type: "inbox-run", taskId: "No!" } }), saved({ action: { type: "loop", on: "yes" } }), saved({ schedule: { kind: "once", at: "soon" } }), saved({ schedule: { kind: "startup", delayMinutes: 121 } }),
  saved({ schedule: { kind: "page", url: "ftp://x", minutes: 30 } }), saved({ schedule: { kind: "page", url: "https://a b", minutes: 30 } }), saved({ schedule: { kind: "page", url: "https://made.up", minutes: 14 } }),
  saved({ schedule: { kind: "folder", path: "/kesher-made-up-none" } }), saved({ schedule: { kind: "folder", path: "relative" } }), saved({ schedule: { kind: "download", match: "x".repeat(101) } }),
];

const SCRIPTS: Script[] = [
  { steps: [...BAD.map((arg): Step => ({ op: "save", at: T, arg })), { op: "list", at: T }] },
  { steps: [
    { op: "save", at: T, arg: saved({ name: `  ${"n".repeat(90)} `, telegram: true }) },
    { op: "list", at: T },
    { op: "tick", at: T + 10 * M },
    { op: "tick", at: T + 30 * M, result: { ok: true, message: "m".repeat(400), link: "#/c/1" } },
    { op: "list", at: T + 31 * M },
    { op: "save", at: T + H, arg: { id: "id-1", name: "Renamed", enabled: false, notify: false, schedule: { kind: "every", minutes: 30 }, action: prompt() } },
    { op: "tick", at: T + 3 * H },
    { op: "run", at: T + 3 * H, arg: "id-1", extra: "\n\nmore" },
    { op: "remove", at: T + 3 * H, arg: "id-1" },
    { op: "list", at: T + 3 * H },
  ] },
  { defaults: true, steps: [{ op: "list", at: T }, { op: "remove", at: T, arg: "default-digest-morning" }, { op: "list", at: T }] },
  { file: "not json", steps: [{ op: "list", at: T }] },
  { file: file(stored("q", prompt({ quiet: true, web: true, folder: "/made-up", modelId: "m", personaId: "p" }), daily, { lastLink: "#/c/old" })), steps: [
    { op: "run", at: T, arg: "q", result: { ok: true, message: "Nothing new.", link: "#/c/q" } },
    { op: "run", at: T + H, arg: "q", result: { ok: true, message: "Something", link: "#/c/q2" } },
    { op: "run", at: T + 2 * H, arg: "q", result: { ok: false, message: "", link: "#/c/q3" } },
    { op: "run", at: T + 3 * H, arg: "q", fail: "boom ".repeat(100) },
    { op: "run", at: T + 3 * H, arg: "missing" },
  ] },
  ...[false, true].map((bare): Script => ({ bare, file: file(
    stored("s", { type: "self-work", hours: 2, goal: " ", repo: "r", check: "c", modelId: "" }), stored("p", { type: "pipeline", pipelineId: "pp", inputs: { a: "b" } }), stored("p2", { type: "pipeline", pipelineId: "pp" }),
    stored("i", { type: "inbox-run", taskId: "t-1" }), stored("ip", { type: "inbox-pause" }), stored("ir", { type: "inbox-resume" }), stored("l", { type: "loop", on: false }), stored("d", { type: "digest" }, daily, { notify: false }),
  ), steps: ["s", "p", "p2", "i", "ip", "ir", "l", "d"].map((arg): Step => ({ op: "run", at: T, arg })) })),
  { file: file(stored("o", prompt(), { kind: "once", at: "2026-12-28T11:00" })), steps: [{ op: "tick", at: T }, { op: "tick", at: T + H }, { op: "list", at: T + H }, { op: "tick", at: T + 30 * H }] },
  { file: file(stored("w", { type: "self-work", hours: 1, whenFree: true }, { kind: "every", minutes: 60 })), steps: [{ op: "tick", at: T + H, busy: true }, { op: "tick", at: T + 5 * H + M, busy: true }, { op: "tick", at: T + 7 * H, draining: true }, { op: "tick", at: T + 7 * H }] },
  { file: file(stored("b", prompt({ background: true }), { kind: "every", minutes: 10 })), steps: [{ op: "tick", at: T + 11 * M, busy: true }, { op: "tick", at: T + 11 * M, held: true }, { op: "tick", at: T + 11 * M, draining: true }, { op: "tick", at: T + 11 * M }] },
  { file: file(stored("u", prompt(), { kind: "startup", delayMinutes: 1 }), stored("off", prompt(), daily, { enabled: false })), steps: [{ op: "tick", at: T + 30_000 }, { op: "tick", at: T + 2 * M }, { op: "tick", at: T + 2 * H }] },
  { file: file(stored("g", prompt({ quiet: false }), { kind: "page", url: "https://made.up/page", minutes: 15 })), steps: [
    { op: "tick", at: T + 16 * M, page: "one\ntwo" },
    { op: "tick", at: T + 32 * M, page: "one \n two" },
    { op: "tick", at: T + 48 * M, page: "one\n\n\ntwo\n" },
    { op: "tick", at: T + 64 * M, page: "one\nthree" },
    { op: "tick", at: T + 80 * M, pageFail: "offline ".repeat(60) },
    { op: "save", at: T + 90 * M, arg: { id: "g", name: "Same page", schedule: { kind: "page", url: "https://made.up/page", minutes: 20 }, action: prompt() } },
    { op: "save", at: T + 91 * M, arg: { id: "g", name: "New page", schedule: { kind: "page", url: "https://made.up/other", minutes: 20 }, action: prompt() } },
    { op: "list", at: T + 92 * M },
  ] },
  { file: file(stored("x", prompt(), { kind: "download" }, { notify: false }), stored("y", prompt(), { kind: "download", match: "Qwen" }), stored("z", prompt(), { kind: "download", match: "other" }, {})), steps: [{ op: "download", at: T, arg: "made-up/qwen.gguf" }] },
];

async function run(s: Script) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-rt-"));
  const path = join(dir, "routines.json");
  if (s.file !== undefined) await writeFile(path, s.file);
  let step: Step = { op: "list", at: T };
  let calls: unknown[] = [];
  const answer = async (...call: unknown[]) => {
    calls.push(call);
    if (step.fail) throw new Error(step.fail);
    return step.result ?? { ok: true, message: "Done it.", link: "#/c/x" };
  };
  const reads = s.steps.some((x) => x.page !== undefined || x.pageFail !== undefined);
  const deps: RoutineDeps = {
    runPipeline: (id, inputs) => answer("pipeline", id, inputs),
    runPrompt: (name, text, modelId, personaId, opts) => answer("prompt", name, text, modelId ?? null, personaId ?? null, opts ?? {}),
    ...(s.bare ? {} : {
      startSelfWork: (o: object) => answer("self-work", o),
      inboxRun: (id: string) => answer("inbox-run", id),
      inboxSet: (p: object) => answer("inbox-set", p),
      digest: () => answer("digest"),
    }),
    busy: () => step.busy === true,
    draining: () => step.draining === true,
    localHeld: () => step.held === true,
    notify: async (...a) => void calls.push(["notify", ...a]),
    discard: async (link) => void calls.push(["discard", link]),
    telegram: async (text) => void calls.push(["telegram", text]),
    ...(reads ? { pageText: async (url: string) => {
      calls.push(["page", url]);
      if (step.pageFail) throw new Error(step.pageFail);
      return step.page ?? "";
    } } : {}),
  };
  let now = s.steps[0]!.at;
  const routines = new Routines(path, deps, () => now, s.defaults ? DEFAULT_ROUTINES : []);
  const ids: string[] = [];
  const named = (text: string) => ids.reduce((t, id, i) => t.split(id).join(`id-${i + 1}`), text);
  const real = (id: string) => ids[Number(/^id-(\d+)$/.exec(id)?.[1] ?? 0) - 1] ?? id;
  const out: unknown[] = [];
  for (const t of s.steps) {
    step = t;
    now = t.at;
    calls = [];
    let result: unknown = null;
    try {
      await routines.start();
      if (t.op === "list") result = await routines.list();
      else if (t.op === "save") {
        const arg = t.arg as { id?: string };
        const r = await routines.save({ ...arg, ...(arg.id ? { id: real(arg.id) } : {}) } as Parameters<Routines["save"]>[0]);
        if (/^[0-9a-f-]{36}$/.test(r.id) && !ids.includes(r.id)) ids.push(r.id);
        result = r;
      } else if (t.op === "remove") await routines.remove(real(t.arg as string));
      else if (t.op === "tick") await routines.tick();
      else if (t.op === "run") await routines.runNow(real(t.arg as string), t.extra);
      else {
        routines.onDownload(t.arg as string);
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch (e) {
      const why = (e as Error).message;
      // The parser's own words differ; the Rust keeper says this.
      result = { error: why.includes("is not valid JSON") ? "routines.json is not valid" : why };
    }
    const text = await readFile(path, "utf8").catch(() => null);
    const marker = await readFile(join(dir, "routines-defaults.json"), "utf8").catch(() => null);
    out.push(JSON.parse(named(JSON.stringify({ result, calls, file: text, marker }))) as unknown);
  }
  routines.close();
  await new Promise((r) => setTimeout(r, 50));
  await rm(dir, { recursive: true, force: true });
  return out;
}

const said = (text: string) => ({ type: "assistant", text });
const CHATS: { limit?: number; looks: (RoutineChatLook | null)[] }[] = [
  { looks: [{ status: "waiting", events: [] }] },
  { looks: [{ status: "running", events: [] }, { status: "idle", events: [said("first"), said("  last\n\nanswer  ")] }] },
  { looks: [{ status: "idle", events: [] }] },
  { looks: [null] },
  { looks: [{ status: "error", events: [said("partial"), { type: "status", status: "error", message: "no" }] }] },
  { looks: [{ status: "error", events: [{ type: "status", status: "error", message: "e".repeat(400) }] }] },
  { looks: [{ status: "error", events: [] }] },
  { limit: 2000, looks: [{ status: "running", events: [] }, { status: "running", events: [said("s".repeat(400))] }] },
  { limit: 90_000, looks: [{ status: "running", events: [] }] },
  { looks: [{ status: "running", events: [] }] },
];

async function chat(c: (typeof CHATS)[number]) {
  let now = T;
  let looks = 0;
  let stopped = 0;
  const result = await awaitRoutineChat({
    look: async () => c.looks[Math.min(looks++, c.looks.length - 1)] ?? undefined,
    stop: () => stopped++,
    link: "#/c/made-up",
    ...(c.limit ? { limitMs: c.limit } : {}),
    now: () => now,
    sleep: async (ms) => void (now += ms),
  });
  return { result, looks, stopped };
}

test("routines_2 identity fixture matches TypeScript", async () => {
  const cases: unknown[] = [];
  for (const s of SCRIPTS) cases.push({ op: "routines", in: s, out: await run(s) });
  for (const c of CHATS) cases.push({ op: "chat", in: c, out: await chat(c) });
  const session = (status: string) => ({ info: () => ({ status }), events: [said(status)] });
  for (const [live, opened] of [["idle", null], [null, "running"], [null, null]] as const) {
    const out = await routineChatLook({ liveSession: () => (live ? session(live) : undefined), open: async () => (opened ? { session: session(opened) } : undefined) }, "c");
    cases.push({ op: "look", in: [live ? { status: live, events: [said(live)] } : null, opened ? { status: opened, events: [said(opened)] } : null], out: out ?? null });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("routines_2", cases);
  assert.deepEqual(readGolden("routines_2").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
