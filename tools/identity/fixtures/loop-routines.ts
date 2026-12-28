/**
 * UA1.3 (docs/RUST_TASKS.md): a recording of when routines run and what they and pipelines do then, as the TypeScript
 * does it today. A clock and timers of the recording's own, scripted answers and made-up routines only; no model,
 * program or network.
 *
 * Writes `loop-routines.jsonl`; `packages/core/src/loop-routines.scenarios.test.ts` holds it to the TypeScript. One line
 * per part: `times` (`nextRun`, `parseAt`, the small rules), `chats` (the wait for a routine's chat), `saves` (what may be
 * saved), `runs` (`Routines` tick after tick: calls, notices, saved routines, the planned wake), `pipelines`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/loop-routines.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Routines: the clock, the local time zone (here UTC), elapsed time and one-shot timers, routines.json and
 *   routines-defaults.json, new ids, a folder watcher, a page's text, `runPipeline`, `runPrompt`, `startSelfWork`,
 *   `inboxRun`, `inboxSet`, `digest`, `busy`, `draining`, `localHeld`, `notify`, `discard`, Telegram.
 * - Chat wait: the chat's status and events, stop, the clock and sleep. Local hold: the model's place, the hours.
 * - Pipelines: their folder, the runs' output folder, new ids, the clock, a model (`ask`), knowledge, images,
 *   transcripts, notify.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PIPELINE_TEMPLATES, Pipelines, type Pipeline, type PipelineDeps, type Step } from "../../../packages/core/src/pipelines.js";
import {
  awaitRoutineChat, DEFAULT_ROUTINES, foundNothing, nextRun, pageChange, parseAt, QUIET_NOTE, ROUTINE_CHAT_LIMIT_MS, routineChatLook, type Routine, type RoutineChatLook,
  type RoutineDeps, routineLocalHeld, Routines, type Schedule, startsAgent, WHEN_FREE_WAIT_MS,
} from "../../../packages/core/src/routines.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0); // a Monday
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const when = (ms: number) => (Number.isFinite(ms) ? iso(ms) : null);

/** The temporary folder; the recording names it "ROOT". */
let root = "";
const ids = new Map<string, string>();
const mask = (s: string): string => {
  const named = s.split(root).join("ROOT").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids.get(id) ?? (ids.set(id, `ID${ids.size + 1}`), ids.get(id)!));
  if (named.startsWith("Invalid regular expression: ")) return "Invalid regular expression: <the engine's words>";
  return named.includes("ROOT") ? named.replaceAll("\\", "/") : named;
};
const masked = (v: unknown): unknown => (typeof v === "string" ? mask(v) : Array.isArray(v) ? v.map(masked) : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)])) : v);

function times(): Obj {
  const cases: Array<[string, Schedule, number?, number?]> = [
    ["daily, later today", { kind: "daily", time: "13:30" }],
    ["daily, passed today", { kind: "daily", time: "00:30" }],
    ["daily, this very minute", { kind: "daily", time: "12:00" }],
    ["weekends only", { kind: "daily", time: "08:00", days: [0, 6] }],
    ["a day that does not exist", { kind: "daily", time: "08:00", days: [9] }],
    ["every, first time", { kind: "every", minutes: 60 }],
    ["every, under five minutes", { kind: "every", minutes: 1 }],
    ["every, after a run", { kind: "every", minutes: 60 }, T0 - 20 * MIN],
    ["every, missed", { kind: "every", minutes: 60 }, T0 - 5 * HOUR],
    ["page, under fifteen minutes", { kind: "page", url: "https://example.com/a", minutes: 1 }],
    ["folder", { kind: "folder", path: "example" }],
    ["download", { kind: "download" }],
    ["startup", { kind: "startup" }, undefined, T0],
    ["startup, delay over the most", { kind: "startup", delayMinutes: 500 }, undefined, T0],
    ["startup, ran in this start", { kind: "startup" }, T0, T0],
    ["startup, ran just before it", { kind: "startup" }, T0 - HOUR, T0],
    ["once, ahead", { kind: "once", at: "2026-12-28T15:00" }],
    ["once, with a space", { kind: "once", at: "2026-12-28 15:00" }],
    ["once, ran", { kind: "once", at: "2026-12-28T11:00" }, T0 - 30 * MIN],
    ["once, missed while closed", { kind: "once", at: "2026-12-28T11:00" }, undefined, T0],
    ["once, no time of day", { kind: "once", at: "2026-12-28" }],
  ];
  const chat = { resolve: (id: string) => ({ provider: { location: id.startsWith("cloud") ? "cloud" : "local" } }) };
  const none = { resolve: (): never => { throw new Error("unknown"); } };
  const held = ([["local-model", T0], ["local-model", T0 + 12 * HOUR], ["cloud-model", T0], [undefined, T0]] as const).map(([model, at]) => ({ model: model ?? null, at: iso(at), held: routineLocalHeld(chat, model, undefined, at) }));
  const actions = ["prompt", "self-work", "inbox-run", "pipeline", "digest", "loop", "inbox-pause", "inbox-resume"];
  return {
    part: "times",
    now: iso(T0),
    numbers: { WHEN_FREE_WAIT_MS, ROUTINE_CHAT_LIMIT_MS, QUIET_NOTE },
    next: cases.map(([why, s, last, started]) => ({ why, schedule: s, last: last ?? null, started: started ?? null, next: when(nextRun(s, T0, last, started)) })),
    parseAt: ["2026-12-28T15:00:00Z", "2026-12-28T15:00+02:00", "2026-12-28 15:00", " 2026-12-28T15:00 ", "2026-12-28", "tomorrow", ""].map((at) => ({ at, ms: when(parseAt(at)) })),
    nothing: ["", "  ", "NOTHING", "**Nothing.**", "nothing new today", "No", "None!", "N/A", "No updates", "אין", "אין חדש", "No mail, one meeting at 10", "Note: look"].map((t) => ({ text: t, nothing: foundNothing(t) })),
    pages: [["a\nb", "a\n b \n"], ["a\nb", "b\nc"], ["", "x".repeat(300)], ["a\n".repeat(2), "a"]].map(([before, after]) => ({ before, after, change: pageChange(before!, after!) })),
    held,
    unknownModel: routineLocalHeld(none, "x", undefined, T0),
    startsAgent: actions.map((type) => ({ type, starts: startsAgent({ action: { type } } as Routine) })),
    defaults: DEFAULT_ROUTINES,
  };
}

async function chats(): Promise<Obj> {
  const cases: Obj[] = [];
  const said = (text: string) => ({ type: "assistant", text });
  const run = async (why: string, looks: Array<RoutineChatLook | undefined>, limitMs?: number) => {
    let now = T0;
    let at = 0;
    let stops = 0;
    const result = await awaitRoutineChat({ look: async () => looks[Math.min(at++, looks.length - 1)], stop: () => void stops++, link: "#/code/example", now: () => now, sleep: async (ms) => void (now += ms), ...(limitMs ? { limitMs } : {}) });
    cases.push({ why, looks, limitMs: limitMs ?? null, result, asked: at, stops });
  };
  await run("answers", [{ status: "running", events: [] }, { status: "idle", events: [said("Two\n\nthings   need you.")] }]);
  await run("waits for an approval", [{ status: "waiting", events: [] }]);
  await run("an error", [{ status: "error", events: [{ type: "status", status: "error", message: "boom" }] }]);
  await run("no answer", [{ status: "idle", events: [] }]);
  await run("the chat is gone", [undefined]);
  await run("past the limit", [{ status: "running", events: [said("Still looking.")] }], 3000);
  await run("past the limit, nothing said", [{ status: "running", events: [] }], 120_000);
  const session = { info: () => ({ status: "idle" }), events: [said("ok")] };
  const opened: string[] = [];
  const source = (live: boolean, there: boolean) => ({ liveSession: () => (live ? session : undefined), open: async (id: string) => (opened.push(id), there ? { session } : undefined) });
  const looked = [];
  for (const [live, there] of [[true, true], [false, true], [false, false]] as const) looked.push({ live, there, look: (await routineChatLook(source(live, there), "chat-1")) ?? null, opened: opened.splice(0) });
  return { part: "chats", cases, looked };
}

/** The recording's clock and one-shot timers. */
let now = T0;
let timers: Array<{ fn: () => void; ms: number; unref(): void }> = [];
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
function fakeTimers(): void {
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    const t = { fn, ms, unref: () => undefined };
    timers.push(t);
    return t;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((t: unknown) => void (timers = timers.filter((x) => x !== t))) as typeof clearTimeout;
  // Elapsed time stands still, so a planned wake reads as "the next due time, at most the 10 minute safety look".
  performance.now = () => 0;
}
const settle = async (ready: () => boolean) => {
  for (let i = 0; i < 100_000 && !ready(); i++) await new Promise<void>((r) => setImmediate(r));
};

interface Answers {
  ok?: boolean;
  message?: string;
  fail?: string;
  busy?: boolean;
  draining?: boolean;
  localHeld?: boolean;
  page?: string;
  pageFails?: string;
}

function host(calls: unknown[], cur: () => Answers, without: string[] = []): RoutineDeps {
  const answer = async (call: Obj) => {
    calls.push(call);
    const a = cur();
    if (a.fail) throw new Error(a.fail);
    return { ok: a.ok ?? true, message: a.message ?? "Done.", link: "#/code/example" };
  };
  const d: RoutineDeps = {
    runPipeline: (id, inputs) => answer({ runPipeline: id, inputs }),
    runPrompt: (name, prompt, modelId, personaId, opts) => answer({ runPrompt: name, prompt, modelId: modelId ?? null, personaId: personaId ?? null, opts }),
    startSelfWork: (o) => answer({ startSelfWork: o }),
    inboxRun: (id) => answer({ inboxRun: id }),
    inboxSet: (patch) => answer({ inboxSet: patch }),
    digest: () => answer({ digest: true }),
    busy: () => !!cur().busy,
    draining: () => !!cur().draining,
    localHeld: () => !!cur().localHeld,
    notify: async (title, body, path) => void calls.push({ notify: title, body, path }),
    discard: async (link) => void calls.push({ discard: link }),
    telegram: async (text) => void calls.push({ telegram: text }),
    pageText: async () => {
      if (cur().pageFails) throw new Error(cur().pageFails);
      return cur().page ?? "";
    },
  };
  for (const k of without) delete (d as unknown as Obj)[k];
  return d;
}

async function saves(): Promise<Obj> {
  now = T0;
  const file = join(root, "saves", "routines.json");
  const calls: unknown[] = [];
  const r = new Routines(file, host(calls, () => ({})), () => now);
  const daily: Schedule = { kind: "daily", time: "08:30" };
  const prompt = { type: "prompt" as const, prompt: "Look" };
  const folder = join(root, "watched");
  await mkdir(folder, { recursive: true });
  const tries: Array<[string, Obj]> = [
    ["no name", { name: "  " }],
    ["a bad time", { schedule: { kind: "daily", time: "25:00" } }],
    ["too often", { schedule: { kind: "every", minutes: 4 } }],
    ["nothing to ask", { action: { type: "prompt", prompt: " " } }],
    ["no pipeline", { action: { type: "pipeline", pipelineId: "" } }],
    ["self-work too long", { action: { type: "self-work", hours: 25 } }],
    ["self-work, an empty project", { action: { type: "self-work", hours: 1, repo: "" } }],
    ["self-work, a goal too long", { action: { type: "self-work", hours: 1, goal: "x".repeat(4001) } }],
    ["a bad inbox task", { action: { type: "inbox-run", taskId: "no such" } }],
    ["loop without on or off", { action: { type: "loop" } }],
    ["once, not a date", { schedule: { kind: "once", at: "soon" } }],
    ["startup too late", { schedule: { kind: "startup", delayMinutes: 121 } }],
    ["not a web page", { schedule: { kind: "page", url: "file:///example", minutes: 60 } }],
    ["a page too often", { schedule: { kind: "page", url: "https://example.com", minutes: 5 } }],
    ["a folder that is not there", { schedule: { kind: "folder", path: join(root, "none") } }],
    ["a folder that is not a full path", { schedule: { kind: "folder", path: "example" } }],
    ["a long download name", { schedule: { kind: "download", match: "x".repeat(101) } }],
    ["a folder", { schedule: { kind: "folder", path: folder } }],
    ["a long name is cut", { name: "example ".repeat(20) }],
  ];
  const cases: Obj[] = [];
  for (const [why, change] of tries) {
    const input = { name: "Example", schedule: daily, action: prompt, ...change } as unknown as Parameters<Routines["save"]>[0];
    cases.push({ why, change, ...(await r.save(input).then((saved) => ({ saved }), (e: Error) => ({ refused: e.message }))) });
  }
  const first = (await r.list())[0]!;
  const edited = await r.save({ id: first.id, name: "Edited", schedule: daily, action: prompt, enabled: false, notify: false, telegram: true });
  const unknown = await r.save({ id: "not-there", name: "New", schedule: daily, action: prompt });
  await r.remove(edited.id);
  const list = await r.list();
  r.close();
  return { part: "saves", cases, edited, unknown, list };
}

async function runs(): Promise<Obj> {
  const scenarios: Obj[] = [];
  let made = 0;
  interface Look extends Answers {
    at: number;
    do?: "tick" | "start" | "runNow" | "download" | "folder" | "restart";
    id?: string;
    label?: string;
  }
  const rt = (id: string, schedule: Schedule, more: Partial<Routine> = {}): Routine => ({ id, name: `Example ${id}`, enabled: true, notify: true, schedule, action: { type: "prompt", prompt: "Look" }, ...more });
  const run = async (why: string, routines: Routine[] | null, looks: Look[], o: { defaults?: boolean; without?: string[] } = {}) => {
    const dir = join(root, `run${++made}`);
    await mkdir(dir, { recursive: true });
    const file = join(dir, "routines.json");
    if (routines) await writeFile(file, JSON.stringify(routines));
    const calls: unknown[] = [];
    let cur: Look = { at: 0 };
    now = T0;
    timers = [];
    const make = () => new Routines(file, host(calls, () => cur, o.without), () => now, o.defaults ? DEFAULT_ROUTINES : []);
    let r = make();
    const inner = () => r as unknown as { running: Set<string>; checkingPages: Set<string>; saving: Promise<void>; folderChanged(id: string, name: string): void };
    const quiet = async () => {
      await settle(() => !inner().running.size && !inner().checkingPages.size);
      await inner().saving;
    };
    const steps: Obj[] = [];
    for (const look of looks) {
      cur = look;
      now = T0 + look.at * MIN;
      calls.length = 0;
      if (look.do === "restart") {
        r.close();
        timers = [];
        r = make();
      }
      await r.start();
      if (look.do === "runNow") await r.runNow(look.id!);
      else if (look.do === "download") r.onDownload(look.label!);
      else if (look.do === "folder") {
        inner().folderChanged(look.id!, "a.txt");
        inner().folderChanged(look.id!, "b.txt");
        const wait = timers.find((t) => t.ms === 20_000);
        if (wait) {
          now += 20_000;
          timers = timers.filter((t) => t !== wait);
          wait.fn();
        }
      } else if (look.do !== "start" && look.do !== "restart") await r.tick();
      await quiet();
      const list = await r.list();
      steps.push({ ...look, calls: structuredClone(calls), wake: timers.map((t) => t.ms), list: list.map(({ id, enabled, nextRun: next, lastRun, lastStatus, lastMessage, lastLink, pageText }) => ({ id, enabled, next, lastRun, lastStatus, lastMessage, lastLink, pageText })) });
    }
    r.close();
    const marker = await readFile(join(dir, "routines-defaults.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => null);
    scenarios.push({ why, routines, ...o, steps, marker });
  };
  const every: Schedule = { kind: "every", minutes: 60 };
  const once: Schedule = { kind: "once", at: "2026-12-28T13:00" };
  await run("every hour: on time, once after a sleep", [rt("a", every)], [{ at: 0, do: "start" }, { at: 59 }, { at: 60 }, { at: 61 }, { at: 600 }]);
  await run("once: runs, then off; not again after a restart", [rt("a", once)], [{ at: 0, do: "start" }, { at: 60 }, { at: 61, do: "restart" }, { at: 70 }]);
  await run("off routines do not run", [rt("a", every, { enabled: false })], [{ at: 0, do: "start" }, { at: 120 }]);
  const bg = { action: { type: "prompt" as const, prompt: "Look", background: true, modelId: "example-model", personaId: "example-persona", web: true, folder: "example" } };
  await run("background waits for a busy chat and the hours", [rt("a", every, bg), rt("b", every), rt("c", { kind: "startup" })], [{ at: 0, do: "start" }, { at: 60, busy: true }, { at: 61, localHeld: true }, { at: 62 }]);
  const free = { action: { type: "self-work" as const, hours: 6, whenFree: true } };
  await run("when free: skipped after four busy hours", [rt("a", { kind: "daily", time: "13:00" }, free)], [{ at: 0, do: "start" }, { at: 60, busy: true }, { at: 300, busy: true }, { at: 301, busy: true }, { at: 302 }]);
  const digest = { action: { type: "digest" as const } };
  await run("an update waits: agents stay due, the rest run", [rt("a", every), rt("b", every, digest)], [{ at: 0, do: "start" }, { at: 60, draining: true }, { at: 61 }]);
  await run("every action", [
    rt("a", every, { action: { type: "pipeline", pipelineId: "p1", inputs: { topic: "example" } } }),
    rt("b", every, { action: { type: "self-work", hours: 2, repo: "example", goal: " ", check: "example check", modelId: "example-model" } }),
    rt("c", every, { action: { type: "inbox-run", taskId: "a-20261228-01" } }),
    rt("d", every, { action: { type: "inbox-pause" } }),
    rt("e", every, { action: { type: "inbox-resume" } }),
    rt("f", every, { action: { type: "loop", on: false } }),
    rt("g", every, { ...digest, notify: false }),
  ], [{ at: 0, do: "start" }, { at: 60 }]);
  await run("actions this build cannot do", [rt("b", every, { action: { type: "self-work", hours: 2 } }), rt("c", every, { action: { type: "inbox-run", taskId: "a-20261228-01" } }), rt("f", every, { action: { type: "loop", on: true } }), rt("g", every, digest)], [{ at: 0, do: "start" }, { at: 60 }], { without: ["startSelfWork", "inboxRun", "inboxSet", "digest"] });
  const heartbeat = rt("a", every, { telegram: true, action: { type: "prompt", prompt: "Look", quiet: true } });
  await run("a quiet check-in", [heartbeat], [{ at: 0, do: "start" }, { at: 60, message: "NOTHING" }, { at: 120, message: "One thing needs you." }, { at: 180, ok: false, message: "" }, { at: 240, fail: "made-up fault" }, { at: 241, do: "runNow", id: "a", message: "A very long answer. ".repeat(30) }]);
  const page: Schedule = { kind: "page", url: "https://example.com/page", minutes: 30 };
  await run("a page: first read, no change, a change, unreadable", [rt("a", page)], [{ at: 0, do: "start" }, { at: 30, page: "one\ntwo" }, { at: 60, page: "one \ntwo" }, { at: 90, page: "one\nthree" }, { at: 120, page: "one\n three\n" }, { at: 150, pageFails: "made-up refusal" }]);
  await run("a page with no reader", [rt("a", page)], [{ at: 0, do: "start" }, { at: 60 }], { without: ["pageText"] });
  await run("a download", [rt("a", { kind: "download", match: "Example" }), rt("b", { kind: "download", match: "other" })], [{ at: 0, do: "download", label: "maker/example-model file.gguf" }]);
  await run("a folder: gathered, then quiet for a minute", [rt("a", { kind: "folder", path: join(root, "watched") })], [{ at: 0, do: "folder", id: "a" }, { at: 1, do: "folder", id: "a" }, { at: 3, do: "folder", id: "a" }]);
  await run("run now on a routine that is not there", [], [{ at: 0, do: "runNow", id: "x" }]);
  await run("the first start makes the defaults", null, [{ at: 0, do: "start" }, { at: 1, do: "restart" }, { at: 555 }, { at: 750 }], { defaults: true });
  return { part: "runs", scenarios };
}

async function pipelines(): Promise<Obj> {
  const dir = join(root, "pipelines");
  const outputs = join(root, "outputs");
  const calls: Obj[] = [];
  let answers: string[] = [];
  const deps: PipelineDeps = {
    ask: async (req) => (calls.push({ ask: req }), answers.shift() ?? "APPROVED"),
    knowledge: async (query, base) => (calls.push({ knowledge: query, base: base ?? null }), "example knowledge"),
    image: async (req) => (calls.push({ image: req }), [{ data: new Uint8Array([1, 2, 3]), mimeType: "image/png" }]),
    transcribe: async (path) => (calls.push({ transcribe: path }), "example transcript"),
    notify: async (title, body) => void calls.push({ notify: title, body }),
  };
  const p = new Pipelines(dir, outputs, deps);
  const cases: Obj[] = [];
  const run = async (why: string, def: Pick<Pipeline, "name" | "steps" | "inputs">, inputs: Record<string, string>, script: string[], stop = false) => {
    answers = [...script];
    calls.length = 0;
    const saved = await p.save({ ...def, id: `p${cases.length + 1}` });
    const started = await p.start(saved.id, { ...inputs });
    if (stop) p.stop(started.id);
    const done = (await p.wait(started.id))!;
    const files: Obj = {};
    for (const f of await readdir(join(outputs, done.id)).catch(() => [] as string[])) files[f] = (await readFile(join(outputs, done.id, f))).toString("base64");
    const { updatedAt: _u, ...kept } = saved;
    cases.push({ why, saved: kept, inputs, script, status: done.status, error: done.error ?? null, vars: { ...done.vars }, log: done.log.map(({ step, type, text }) => ({ step, type, text })), made: done.files, files, calls: structuredClone(calls) });
  };
  const template = (i: number, id: string) => ({ ...PIPELINE_TEMPLATES[i]!, name: `${PIPELINE_TEMPLATES[i]!.name} ${id}` });
  await run("write, review, improve", template(0, "1"), { task: "an example text" }, ["draft one", "Fix the start.", "draft two", "APPROVED"]);
  await run("a meeting", template(1, "2"), { recording: ' "example/meeting.wav" ' }, ["notes", "- Dana: send it\n2) Noa: read it", "mail one", "mail two"]);
  await run("line by line", template(2, "3"), { text: "one\ntwo", language: "Hebrew" }, ["אחת", "שתיים"]);
  await run("pictures, four at most", template(3, "4"), { theme: "example" }, ["a\nb\nc\nd\ne"]);
  const s = (x: Obj) => x as unknown as Step;
  await run("every test, a break and the other steps", {
    name: "Tests",
    inputs: [{ name: "word" }],
    steps: [
      s({ type: "knowledge", query: "about {{word}}", base: "example", output: "k" }),
      ...(["contains", "equals", "regex", "empty", "ask"] as const).map((kind) => s({ type: "if", test: { kind, text: "{{word}}", value: kind === "regex" ? "^ex" : "example" }, then: [s({ type: "set", value: "yes", output: `${kind}_` })], else: [s({ type: "set", value: "no", output: `${kind}_` })] })),
      s({ type: "if", test: { kind: "empty", text: "{{missing}}", not: true }, then: [] }),
      s({ type: "loop", mode: "times", count: 3, steps: [s({ type: "if", test: { kind: "equals", text: "{{index}}", value: "2" }, then: [s({ type: "break" })] }), s({ type: "set", value: "{{index}}", output: "last" })] }),
      s({ type: "save", file: "../{{word}}:?.txt", content: "{{k}}" }),
      s({ type: "notify", message: "{{word}} {{ missing }}." }),
    ],
  }, { word: "example" }, ["כן, בהחלט"]);
  await run("a bad pattern ends in an error", { name: "Bad", inputs: [], steps: [s({ type: "if", test: { kind: "regex", text: "a", value: "(" }, then: [] })] }, {}, []);
  await run("loops without end are stopped", { name: "Endless", inputs: [], steps: [s({ type: "loop", mode: "times", count: 500, max: 900, steps: [s({ type: "loop", mode: "times", count: 10, steps: [s({ type: "set", value: "x", output: "x" })] })] })] }, {}, []);
  await run("stopped by the user", template(0, "8"), { task: "an example text" }, ["draft"], true);
  const refused: Obj[] = [];
  let deep: Step = s({ type: "break" });
  for (let i = 0; i < 10; i++) deep = s({ type: "loop", mode: "times", steps: [deep] });
  for (const [why, def] of [
    ["no name", { name: " ", steps: [] }],
    ["steps that are not a list", { name: "x", steps: "no" }],
    ["a step with no type", { name: "x", steps: [{}] }],
    ["a bad output name", { name: "x", steps: [{ id: "a", type: "set", value: "", output: "two words" }] }],
    ["a break outside a loop", { name: "x", steps: [{ type: "break" }] }],
    ["until with no test", { name: "x", steps: [{ id: "l", type: "loop", mode: "until", steps: [] }] }],
    ["too deep", { name: "x", steps: [deep] }],
  ] as const)
    refused.push({ why, refused: await p.save(def as never).then(() => null, (e: Error) => e.message) });
  refused.push({ why: "start one that is not there", refused: await p.start("none", {}).then(() => null, (e: Error) => e.message) });
  await p.remove("p8");
  return { part: "pipelines", cases, refused, left: (await p.list()).map((x) => x.id) };
}

async function main(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "loop-routines-"));
  const lines: unknown[] = [times(), await chats()];
  fakeTimers();
  lines.push(await saves(), await runs());
  Object.assign(globalThis, real);
  lines.push(await pipelines());
  writeGolden("loop-routines", lines.map(masked));
  await rm(root, { recursive: true, force: true });
}
await main();
