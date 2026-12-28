/**
 * TO3.1 (docs/RUST_TASKS.md): a recording of the gate's turns with a scripted model, as the TypeScript runs them today:
 * sorting a message (`ChatGate.decide`), the quick turn and its tool calls, translating a Hebrew message in, and a
 * plan from its request through its card events, a busy PC, the user's choices and a restart. The library functions
 * under it (classify, validatePlan, preflight) have their own recording, `gate-plan.ts`. The model and the PC are
 * stand-ins: nothing is loaded and no program runs.
 *
 * Writes `gate.jsonl`; `packages/core/src/gate.scenarios.test.ts` holds it to the TypeScript. Clock values and plan and
 * call ids are written as `<now>`, `plan-N` and `gate-<t>-N`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/gate.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The model: one JSON call (system, user, schema, cancel, strict), its name and state, whether the PC is paused.
 * - Settings: on, translate. The clock and random ids.
 * - The chat of a plan: the manifest of models, loading one, running one step, showing a card event.
 * - The PC: the heavy-work gate, busy, free and own graphics memory, unloading media and the chat model.
 * - The store of scheduled plans: load, save.
 */
import type { GatePlanStep, GatePlanUpdate, GateText } from "../../../packages/shared/src/index.js";
import { ChatGate, ackLoading, ackProgress, ackReading, planSummary, readingSeconds, type ChatGateDeps, type PlanChat } from "../../../packages/core/src/gate/chat-gate.js";
import { busyGateTurn } from "../../../packages/core/src/gate/busy-turn.js";
import { checkGateArgs, gateModelTurn, gateStepSchema, gateSystem, gateToolArgs, gateToolSpec, isGateCall, transcript } from "../../../packages/core/src/gate/gate-turn.js";
import { protect, restore, translateInput } from "../../../packages/core/src/gate/translate-in.js";
import type { ManifestEntry } from "../../../packages/core/src/gate/manifest.js";
import type { StoredPlan } from "../../../packages/core/src/gate/gate-store.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const planIds: string[] = [];
const tidy = (v: unknown): unknown => {
  if (v === undefined) return null;
  let text = JSON.stringify(v).replace(/gate-[0-9a-z]{6,}-(\d+)/g, "gate-<t>-$1").replace(/"since":\d+/g, '"since":"<now>"');
  planIds.forEach((id, i) => (text = text.replaceAll(id, `plan-${i + 1}`)));
  return JSON.parse(text);
};
const add = (part: string, why: string, data: Record<string, unknown>) => cases.push(tidy({ part, why, ...data }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, fn: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (fn()) return void (await sleep(30));
    await sleep(10);
  }
  throw new Error(`timed out: ${what}`);
}
const never = () => new Promise<string>(() => undefined);

/** A scripted model: each call takes the next answer (an Error is thrown, "never" hangs) and records what it was sent. */
function scripted(answers: Array<string | Error>) {
  const sent: unknown[] = [];
  const ask = async (system: string, user: string, schema: Record<string, unknown>, _s: AbortSignal, opts?: { strict?: boolean }) => {
    sent.push({ system, user, schema, strict: !!opts?.strict });
    const a = answers.shift() ?? "nothing left";
    if (a instanceof Error) throw a;
    return a === "never" ? never() : a;
  };
  return { ask, sent };
}
const signal = new AbortController().signal;
const tool = (name: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({ name, description: `made-up  ${name}\n tool`, inputSchema: { type: "object", properties, required } });

// Translating a Hebrew message in.
for (const text of ["תקן את `hello()` בקובץ src/app.ts", "ראה https://example.com/a?b=1 ואת C:\\example\\file.txt", "```js\nx()\n```\nמה זה עושה?", "שלום ⟦0⟧ עולם", "@example אמר #tag"]) {
  const p = protect(text);
  add("protect", text, { out: p, back: restore(p.text, p.kept) });
}
add("restore", "a placeholder missing", { out: restore("no slot", ["x"]) });
add("restore", "a placeholder twice", { out: restore("⟦0⟧ ⟦0⟧", ["x"]) });
add("restore", "an unknown placeholder", { out: restore("⟦0⟧ ⟦3⟧", ["x"]) });
for (const [why, text, answer] of [
  ["translated", "תפתח את README.md", '{"en":"Open ⟦0⟧"}'],
  ["no Hebrew", "open the file", '{"en":"x"}'],
  ["only kept pieces", "```\n// שלום\n```", '{"en":"x"}'],
  ["too long", "א".repeat(4001), '{"en":"x"}'],
  ["a placeholder lost", "תפתח את README.md", '{"en":"Open it"}'],
  ["Hebrew left", "שלום", '{"en":"שלום"}'],
  ["empty", "שלום", '{"en":"  "}'],
  ["not JSON", "שלום", "Hello"],
  ["the call fails", "שלום", new Error("made-up failure")],
  ["too slow", "שלום", "never"],
] as const) {
  const m = scripted([answer]);
  const out = await translateInput(m.ask, text, signal, 50);
  add("translate", why, { text: text.length > 200 ? `${text.length} characters` : text, out: out ?? null, sent: m.sent });
}

// The gate's own turn.
const tools = [tool("web_search", { query: { type: "string" } }, ["query"]), tool("task_board", { action: { enum: ["read", "add"] } })];
const travel = [tool("flight_prices", { from: { type: "string" }, to: { type: "string" }, days: { type: "integer" } }, ["from", "to"])];
for (const t of tools) add("spec", t.name, { out: gateToolSpec(t) });
add("args", "the board is read only", { out: gateToolArgs("task_board", { action: "add", text: "x" }) });
add("args", "another tool as given", { out: gateToolArgs("web_search", { query: "x" }) });
for (const [why, args] of [["fits", { from: "TLV", to: "FCO", days: 3, extra: 1 }], ["a missing one", { from: "TLV" }], ["a wrong type", { from: "TLV", to: "FCO", days: "3" }], ["empty", { from: "", to: "FCO" }]] as const) add("check", why, { args, out: checkGateArgs(travel[0]!.inputSchema, args) ?? null });
add("schema", "no tools", { out: gateStepSchema([]) });
add("schema", "tools", { out: gateStepSchema(tools) });
add("schema", "travel tools", { out: gateStepSchema(travel) });
const now = () => ({ toString: () => "Mon Jan 01 2035 09:00:00 (example)" }) as unknown as Date;
add("system", "no tools", { out: gateSystem(now(), []) });
add("system", "travel", { out: gateSystem(now(), travel) });
const messages: any[] = [
  { role: "user", content: "hi" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "web_search", arguments: { query: "example" } }] },
  { role: "tool", toolName: "web_search", content: "r".repeat(1600) },
  { role: "tool", content: "other" },
  { role: "assistant", content: "Done." },
  { role: "system", content: "not shown" },
];
add("transcript", "a chat", { messages, out: transcript(messages) });
for (const id of ["gate-abc-0", "call-1", undefined]) add("isGateCall", String(id), { out: isGateCall(id) });

async function turn(why: string, answers: Array<string | Error>, list = tools): Promise<void> {
  const m = scripted(answers);
  const said: string[] = [];
  const run = gateModelTurn(m.ask, now);
  try {
    const out = await run({ messages: [{ role: "system", content: "s" }, { role: "user", content: "weather?" }], tools: list } as any, signal, (t) => said.push(t));
    add("turn", why, { out, said, asked: m.sent.map((s: any) => ({ user: s.user, strict: s.strict })) });
  } catch (e) {
    add("turn", why, { error: (e as Error).message, asked: m.sent.length });
  }
}
await turn("a tool call", ['{"action":"tool","tool":"web_search","args":{"query":"weather"}}']);
await turn("the board asked to write", ['{"action":"tool","tool":"task_board","args":{"action":"add"}}']);
await turn("an answer", ['{"action":"answer","text":"  Sunny.  "}']);
await turn("a long answer is cut", [JSON.stringify({ action: "answer", text: "x".repeat(1600) })]);
await turn("handed to the big model", ['{"action":"answer","text":""}']);
await turn("a tool that was not given", ['{"action":"tool","tool":"run_command","args":{}}']);
await turn("broken then fixed", ["nope", '{"action":"answer","text":"ok"}']);
await turn("broken twice", ["nope", "still nope"]);
await turn("the call fails", [new Error("made-up engine failure")]);
await turn("a travel call without its required fields", ['{"action":"tool","tool":"flight_prices","args":{}}', '{"action":"tool","tool":"flight_prices","args":{"from":"TLV","to":"FCO","other":1}}'], travel);
const busy = busyGateTurn("שלום");
add("busy", "a game holds the card", { modelId: busy.modelId, he: (await busy.model({} as any, signal, () => undefined)).text, en: (await busyGateTurn("hi").model({} as any, signal, () => undefined)).text });

// Lines shown while a message is read or a model loads.
add("lines", "reading and loading", { out: [readingSeconds(12_000, 500), readingSeconds(100) ?? null, ackReading(900, 9), ackReading(12_400, 25), ackLoading("example", 20), ackProgress("example", 5, 20), ackProgress("example", 30, 20)] });

// The chat gate: sorting a message, the quick turn, the translators.
async function sorting(why: string, o: { on?: boolean; translate?: boolean; answers?: Array<string | Error>; state?: "ready" | "busy" | "unloaded"; paused?: boolean; text?: string; force?: boolean; travel?: boolean; name?: string }): Promise<void> {
  const m = scripted(o.answers ?? ['{"route":"quick"}']);
  const log: string[] = [];
  const warmed: boolean[] = [];
  const gate = new ChatGate({
    settings: () => ({ on: o.on !== false, model: "", threads: 0, translate: !!o.translate, defaultForNew: false }),
    ask: (force) => (o.on !== false || force ? m.ask : undefined),
    modelName: () => o.name,
    modelId: () => "example/gate",
    paused: () => !!o.paused,
    ...(o.state ? { modelState: () => o.state! } : {}),
    warm: async (needed) => void warmed.push(needed),
    translate: async (s) => `en:${s}`,
    pc: {} as ChatGateDeps["pc"],
    log: (l) => log.push(l.replace(/ in \d+ ms/, " in <ms> ms")),
  });
  const text = o.text ?? "what time is it?";
  const on = gate.on(o.force);
  const status = await gate.status();
  const { ms: _ms, ...decision } = await gate.decide(text, signal, o.force, o.travel);
  const quick = gate.quickTurn(["web_search", "run_command", "write_file"], o.force);
  let answer: unknown;
  if (quick) {
    try {
      answer = await quick.model({ messages: [{ role: "user", content: text }], tools: [tool("web_search")] } as any, signal, () => undefined);
    } catch (e) {
      answer = { error: (e as Error).message };
    }
  }
  const inward = gate.inputTranslatorFor("שלום", o.force);
  const outward = gate.translatorFor("שלום", o.force);
  await sleep(10);
  add("gate", why, { options: o.answers ? { ...o, answers: o.answers.map(String) } : o, on, status, decision, quick: quick ? { modelId: quick.modelId, tools: quick.tools } : null, answer, recent: gate.recent().map(({ at: _at, ms: _m, ...r }) => r), translators: { in: !!inward, out: outward ? await outward("שלום", signal) : null }, warmed, log });
}
await sorting("quick, answered", { answers: ['{"route":"quick"}', '{"action":"answer","text":"Noon."}'], name: "example-model" });
await sorting("quick, a tool call", { answers: ['{"route":"quick"}', '{"action":"tool","tool":"web_search","args":{}}'] });
await sorting("quick, handed over", { answers: ['{"route":"quick"}', '{"action":"answer"}'] });
await sorting("quick, then the model fails", { answers: ['{"route":"quick"}', new Error("made-up failure")] });
await sorting("big", { answers: ['{"route":"big"}', '{"action":"answer"}'] });
await sorting("a broken sort", { answers: ["x", "y", '{"action":"answer"}'] });
await sorting("off", { on: false });
await sorting("off but asked for", { on: false, force: true, translate: true, answers: ['{"route":"quick"}', '{"action":"answer","text":"ok"}'] });
await sorting("translating", { translate: true, answers: ['{"route":"quick"}', '{"action":"answer","text":"ok"}'] });
await sorting("paused", { paused: true, translate: true });
await sorting("model not loaded", { state: "unloaded" });
await sorting("model busy", { state: "busy" });
await sorting("a short travel message", { travel: true, text: "flights to Rome", answers: ['{"action":"answer","text":"ok"}'] });

// Plans.
const entry = (name: string, kind: ManifestEntry["kind"], vramMb: number, extra: Partial<ManifestEntry> = {}): ManifestEntry => ({ name, kind, vramMb, loadSec: 10, measured: false, ...extra });
const manifest = () => [entry("painter", "image", 8000, { tool: "generate_image" }), entry("painter-small", "image", 2000, { tool: "generate_image" }), entry("composer", "music", 4000, { tool: "make_music" }), entry("writer", "chat", 6000, { path: "/example/writer.gguf", loaded: true })];
const step = (id: string, kind: string, model: string, dependsOn: string[] = []) => ({ id, kind, model, input: `made-up ${kind} for ${id}`, dependsOn });
const planJson = (...steps: unknown[]) => JSON.stringify({ steps });
const threeSteps = planJson(step("s1", "image", "painter"), step("s2", "music", "composer"), step("s3", "chat", "writer", ["s1"]));

const saved: StoredPlan[][] = [];
interface World {
  gate: ChatGate;
  chat: PlanChat;
  events: Array<{ update: GatePlanUpdate; text: GateText }>;
  calls: string[];
  log: string[];
  pc: { busy?: { he: string; en: string; soft?: boolean }; free: number; own: number; fail: Set<string>; hang: Set<string> };
}
function world(answers: Array<string | Error>, stored?: StoredPlan[]): World {
  const m = scripted(answers);
  const events: World["events"] = [];
  const calls: string[] = [];
  const log: string[] = [];
  const pc: World["pc"] = { free: 24_000, own: 0, fail: new Set(), hang: new Set() };
  const models = manifest();
  const chat: PlanChat = {
    chatId: "chat-1",
    manifest: async () => models,
    loadModel: async (e) => void calls.push(`load ${e.name}`),
    runStep: (s: GatePlanStep, inputs, sig) => {
      calls.push(`run ${s.id} with ${s.model}${Object.keys(inputs).length ? ` after ${Object.keys(inputs).join("+")}` : ""}`);
      if (pc.hang.has(s.id)) return new Promise((_res, rej) => sig.addEventListener("abort", () => rej(new Error("aborted")), { once: true }));
      if (pc.fail.has(s.id)) return Promise.reject(new Error(`made-up failure of ${s.id}`));
      return Promise.resolve({ ref: `${s.id}.done` });
    },
    emit: (_planId, update, text) => events.push(structuredClone({ update, text })),
  };
  const gate = new ChatGate({
    settings: () => ({ on: true, model: "", threads: 0, translate: false, defaultForNew: false }),
    ask: () => m.ask,
    modelId: () => "example/gate",
    paused: () => false,
    pc: {
      gate: { run: (label, job) => (calls.push(`heavy: ${label.en}`), job()) },
      busy: async () => pc.busy,
      freeVramMb: async () => pc.free,
      ownVramMb: async () => pc.own,
      freeOwn: async () => void calls.push("free own models"),
      unloadMedia: async () => void calls.push("unload media"),
      unloadMain: async () => void calls.push("unload main"),
    },
    store: { load: () => stored ?? [], save: (items) => void saved.push(structuredClone([...items])) },
    planStartDelayMs: 20,
    log: (l) => log.push(l),
  });
  return { gate, chat, events, calls, log, pc };
}
const phases = (w: World, phase: string) => w.events.filter((e) => e.update.phase === phase).length;
const finished = (w: World) => until("done", () => phases(w, "done") > 0);
const made = (w: World) => ({ events: w.events, calls: w.calls, log: w.log });

async function start(w: World, text = "make a picture, then a song, then a caption") {
  const t = await w.gate.plan(text, w.chat, signal);
  const said: string[] = [];
  const reply = t ? await t.model({} as any, signal, (s) => said.push(s)) : undefined;
  const planId = w.gate.running("chat-1").at(-1)?.planId;
  if (planId) planIds.push(planId);
  return { planId: planId!, turn: t ? { modelId: t.modelId, tools: t.tools, said, reply } : null };
}

for (const [why, answers] of [
  ["no plan: the answer is not JSON", ["x", "y"]],
  ["no plan: an unknown model", [planJson(step("s1", "image", "nobody"))]],
  ["no plan: a circle", [planJson(step("s1", "image", "painter", ["s2"]), step("s2", "music", "composer", ["s1"]))]],
  ["no plan: the call fails", [new Error("made-up failure")]],
] as Array<[string, Array<string | Error>]>) {
  const w = world(answers);
  add("plan", why, { ...(await start(w)), ...made(w) });
}
{
  const w = world([threeSteps]);
  const s = await start(w);
  await finished(w);
  add("plan", "three steps to the end", { ...s, ...made(w), running: w.gate.running("chat-1") });
}
{
  const w = world([threeSteps]);
  const s = await start(w, "צייר ותכין שיר וכיתוב");
  const bad = w.gate.reorder("chat-1", s.planId, ["s3", "s1", "s2"]);
  const good = w.gate.reorder("chat-1", s.planId, ["s2", "s1", "s3"]);
  const skipped = w.gate.skip("chat-1", s.planId, "s2");
  await finished(w);
  add("plan", "reordered and one step skipped before it starts, in Hebrew", { ...s, bad, good, skipped, ...made(w) });
}
{
  const w = world([threeSteps]);
  w.pc.fail.add("s1");
  const s = await start(w);
  await finished(w);
  add("plan", "a step fails twice", { ...s, ...made(w) });
}
{
  const w = world([threeSteps]);
  w.pc.hang.add("s2");
  const s = await start(w);
  await until("s2", () => w.calls.some((c) => c.startsWith("run s2")));
  const other = w.gate.cancel("chat-2", s.planId);
  const cancelled = w.gate.cancel("chat-1", s.planId);
  await finished(w);
  add("plan", "cancelled while a step runs", { ...s, other, cancelled, ...made(w), after: w.gate.reorder("chat-1", s.planId, []) });
}
{
  const w = world([planJson(step("s1", "image", "painter"))]);
  w.pc.busy = { he: "משחק פועל", en: "a game is running", soft: true };
  const s = await start(w);
  await until("paused", () => phases(w, "paused") === 1);
  const smaller = w.gate.smaller("chat-1", s.planId);
  await finished(w);
  add("plan", "a game runs: the smaller model", { ...s, smaller, ...made(w) });
}
{
  const w = world([planJson(step("s1", "music", "composer"))]);
  w.pc.free = 1000;
  const s = await start(w);
  await until("paused", () => phases(w, "paused") === 1);
  const smaller = w.gate.smaller("chat-1", s.planId);
  const waiting = w.gate.waitFree("chat-1", s.planId);
  await until("waiting", () => phases(w, "paused") === 2);
  w.pc.own = 9000;
  w.gate.waitFree("chat-1", s.planId);
  await finished(w);
  add("plan", "not enough memory: wait, then room once our own models go", { ...s, smaller, waiting, ...made(w) });
}
{
  const w = world([planJson(step("s1", "image", "painter"))]);
  w.pc.busy = { he: "המחשב עסוק", en: "the PC is busy" };
  saved.length = 0;
  const s = await start(w);
  await until("paused", () => phases(w, "paused") === 1);
  const at = w.gate.schedule("chat-1", s.planId, 4_102_444_800_000);
  await until("scheduled", () => phases(w, "paused") === 2);
  const listed = w.gate.scheduled();
  const moved = w.gate.reschedule(s.planId, "free");
  await until("moved", () => phases(w, "paused") === 3);
  const kept = structuredClone(saved.at(-1)!);
  const off = w.gate.unschedule(s.planId);
  await until("held", () => phases(w, "paused") === 4);
  const gone = w.gate.scheduled();
  w.gate.cancel("chat-1", s.planId);
  await finished(w);
  add("plan", "scheduled, moved, taken off the schedule", { ...s, at, listed, moved, off, gone, kept, ...made(w) });

  const again = world([], [...kept, { planId: "broken" } as StoredPlan]);
  const restored = await again.gate.restore(() => again.chat);
  await finished(again);
  add("plan", "restored after a restart, then it runs", { stored: kept, restored, ...made(again), savedLast: saved.at(-1) });
}
add("summary", "empty plan in both languages", { he: planSummary({ steps: [] }, true), en: planSummary({ steps: [] }, false) });

writeGolden("gate", cases);
process.exit(0);
