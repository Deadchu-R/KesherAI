/**
 * TO-07 (docs/RUST_SPLIT.md): what the app gives the gate, as the TypeScript builds it: the model and PC side
 * (server/build-gate.ts), the chat of a plan (ConversationManager.planChat) and the file of scheduled steps (gate-store.ts).
 * Every part under them is a stand-in: no model is loaded, no program runs, and the only files are temporary ones.
 *
 * Writes `gate-hosts.jsonl`; `packages/core/src/gate-hosts.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/gate-hosts.ts`.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationManager } from "../../../packages/core/src/conversations.js";
import { GateStore } from "../../../packages/core/src/gate/gate-store.js";
import { buildGate } from "../../../packages/core/src/server/build-gate.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (part: string, why: string, data: Record<string, unknown>) => cases.push({ part, why, ...data });
const caught = (p: Promise<unknown>) => p.then((v) => ({ ok: v ?? null }), (e: Error) => ({ error: e.message }));
const temp = await mkdtemp(join(tmpdir(), "gate-hosts-"));

/** The gate over stand-ins described by `o`; `calls` collects what reached them. */
function gate(o: any, calls: unknown[]): any {
  const g: any = buildGate({
    config: { gate: { on: o.on ?? true, translate: o.translate ?? true }, cpuPool: { keepLoaded: o.keep ?? false } } as any,
    cpu: {
      enabled: () => o.enabled ?? true,
      gateRole: async () => (o.role === null ? undefined : "gate"),
      gateFile: async () => (o.file === null ? undefined : (o.file ?? "example-small.Q4.GGUF")),
      complete: async (role: string, messages: unknown, options: unknown) => (calls.push(["complete", role, messages, options]), "{}"),
      pool: {
        status: () => ({ stopped: o.stopped ?? false, keep: o.keeps ?? [], throttle: o.throttle }),
        modelState: () => o.state ?? "ready",
        warm: async (role: string) => void calls.push(["warm", role]),
      },
    } as any,
    guard: {
      status: () => ({ cards: o.cards ?? [], standby: o.standby, cooling: o.cooling ?? false, paused: o.paused ?? false, systemHold: o.hold, systemHoldHe: o.holdHe }) as any,
      unloadLoaded: async () => void calls.push(["unloadLoaded"]) as any,
      unloadProvider: async (id: string) => void calls.push(["unload", id]) as any,
    },
    engine: () => o.engine ?? { running: false },
    lightProfile: () => (o.apps ? { pausesInbox: () => o.apps } : undefined),
    translator: () => (o.translator === null ? undefined : ({ translate: async (s: string, to: string) => ({ text: `${to}:${s}` }) }) as any),
    scheduledFile: join(temp, "unused.json"),
    log: () => undefined,
  });
  return g.deps;
}

const MODEL: [string, Record<string, unknown>][] = [
  ["on", {}],
  ["off", { on: false }],
  ["no pool", { enabled: false }],
  ["no model", { role: null, file: null, translator: null }],
  ["stopped", { stopped: true }],
  ["stopped but kept", { stopped: true, keeps: ["gate"] }],
  ["throttle pause", { throttle: "pause" }],
  ["throttle slow", { throttle: "slow" }],
  ["keep loaded, busy", { keep: true, state: "busy" }],
  ["unloaded", { state: "unloaded" }],
];
for (const [why, o] of MODEL) {
  const calls: unknown[] = [];
  const deps = gate(o, calls);
  const ask = deps.ask(false);
  add("model", why, {
    options: o,
    ask: !!ask,
    askForced: !!deps.ask(true),
    paused: deps.paused(),
    name: (await deps.modelName()) ?? null,
    id: deps.modelId(),
    state: await deps.modelState(),
    asked: ask ? await caught(ask("system", "user", { type: "object" }, new AbortController().signal)) : null,
    warmUp: await caught(deps.warm(false)),
    warmNeeded: await caught(deps.warm(true)),
    translated: await caught(deps.translate("Hello.", new AbortController().signal)),
    calls,
  });
}

const gguf = join(temp, "example-7b.Q4_K_M.gguf");
await writeFile(gguf, Buffer.alloc(3 * 1024 * 1024));
const PC: [string, Record<string, unknown>][] = [
  ["free", {}],
  ["a game", { apps: ["Example Game", "Example Editor"], paused: true }],
  ["no heavy app", { apps: [] }],
  ["play", { standby: { state: "paused" }, cooling: true }],
  ["hot", { cooling: true, paused: true }],
  ["paused", { paused: true, hold: "memory is full" }],
  ["held", { hold: "memory is full", holdHe: "הזיכרון מלא" }],
  ["held without Hebrew", { hold: "memory is full" }],
  ["cards", { cards: [{ memTotal: 8 * 1024 ** 3, memUsed: 3 * 1024 ** 3 }, { memTotal: 24 * 1024 ** 3, memUsed: 1024 ** 3 }] }],
  ["engine loaded", { engine: { running: true, modelPath: gguf } }],
  ["engine stopped", { engine: { running: false, modelPath: gguf } }],
  ["engine file gone", { engine: { running: true, modelPath: join(temp, "gone.gguf") } }],
];
for (const [why, o] of PC) {
  const calls: unknown[] = [];
  const { pc } = gate(o, calls);
  const busy = (await pc.busy()) ?? null;
  const free = (await pc.freeVramMb()) ?? null;
  const own = await pc.ownVramMb();
  await pc.freeOwn();
  await pc.unloadMedia();
  await pc.unloadMain();
  // Paths under the temporary folder are written with "/" on every system.
  const options = JSON.parse(JSON.stringify(o).replaceAll(JSON.stringify(temp).slice(1, -1), "<temp>"), (_k, x) => (typeof x === "string" && x.startsWith("<temp>") ? x.replaceAll("\\", "/") : x));
  add("pc", why, { options, busy, free, own, calls });
}

/** The chat of a plan over stand-ins; `log` collects what reached them. */
function planChat(o: any, log: unknown[]): any {
  const tool = (name: string) => ({
    spec: { name },
    run: async (args: unknown, ctx: any) => (log.push(["tool", name, args, ctx.lastUser]), o.out ?? { output: "made", assetIds: ["a1"] }),
  });
  const self = {
    deps: {
      library: { summary: () => ({ kind: "chat", title: o.title }) },
      config: { activeModels: { chat: o.active } },
      helperEngine: { localModels: async () => o.files ?? [] },
      registry: {
        resolve: (id: string) => ({
          providerModelId: id,
          provider: {
            id: "example",
            location: "local",
            chat: async function* (req: any) {
              log.push(["turn", id, req.messages]);
              yield { type: "delta", text: o.answer ?? "done" };
            },
          },
        }),
      },
    },
    auto: { models: async () => o.rows ?? [], load: async (path: string, title: string) => (log.push(["load", path, title]), "engine/loaded") },
    sessions: new Map(o.session === null ? [] : [["c1", { modelId: o.session ?? "example/chat", gateEvent: (e: unknown) => log.push(["event", e]) }]]),
    toolsFor: () => ({ tools: (o.tools ?? []).map(tool) }),
    contextFor: () => o.ctx ?? 8192,
    codeGuard: () => ({}),
  };
  return (ConversationManager.prototype as any).planChat.call(self, "c1");
}

const ROWS = [
  { name: "example-7b-q4", path: "/models/example-7b-q4.gguf", loadSec: 12, loaded: true },
  { name: "example-coder-q8", path: "/models/example-coder-q8.gguf", loadSec: 0, loaded: false },
  { name: "cloud model", loaded: false },
];
const FILES = [{ path: "/models/example-7b-q4.gguf", sizeGiB: 4 }, { path: "/models/example-coder-q8.gguf", sizeGiB: 9.5 }];
const MANIFEST = { rows: ROWS, files: FILES, tools: ["read_file", "generate_video", "generate_image"] };
add("chat", "manifest", { options: MANIFEST, got: await planChat(MANIFEST, []).manifest() });

const step = (kind: string, model = kind) => ({ id: "s2", kind, model, input: "a red kite", dependsOn: ["s1"], estSec: 5 });
const INPUTS = { s1: { ref: "r1", text: "the words" }, s0: { ref: "r0" } };
const RUNS: [string, Record<string, unknown>, ReturnType<typeof step>][] = [
  ["image", { tools: ["generate_image"] }, step("image")],
  ["video id", { tools: ["generate_video"], out: { output: "x".repeat(400), videoIds: ["v1"], assetIds: [] } }, step("video")],
  ["music id", { tools: ["make_music"], out: { output: "ok", audioIds: ["m1"] } }, step("music")],
  ["no file came", { tools: ["generate_image"], out: { output: "refused ".repeat(60) } }, step("image")],
  ["no such tool", { tools: ["generate_video"] }, step("image")],
  ["chat turn", { answer: "y".repeat(4100) }, step("chat", "example-7b-q4")],
  ["no session", { session: null, active: "example/active" }, step("code", "example-coder-q8")],
  ["vision turn", {}, step("vision", "example-vl")],
];
for (const [why, o, s] of RUNS) {
  const log: unknown[] = [];
  const got = await caught(planChat(o, log).runStep(s, INPUTS, new AbortController().signal));
  add("chat", why, { options: o, step: s, inputs: INPUTS, got, log });
}

for (const [why, o] of [["loaded", { title: "Example chat" }], ["untitled", {}]] as [string, any][]) {
  const log: unknown[] = [];
  const chat = planChat(o, log);
  await chat.loadModel({ name: "example-7b-q4", path: "/models/example-7b-q4.gguf" }, new AbortController().signal);
  await chat.runStep({ ...step("chat", "example-7b-q4"), dependsOn: [] }, {}, new AbortController().signal);
  chat.emit("p1", { phase: "running", stepId: "s2", step: 1, total: 2 }, { he: "שלב", en: "Step" });
  add("load", why, { options: o, log });
}

const plan = { planId: "p1", chatId: "c1", plan: { steps: [{ id: "s1", kind: "image", model: "image", input: 'a "kite"\n', dependsOn: [], estSec: 25.5 }] }, snapshot: { states: { s1: "pending" }, results: {}, stepId: "s1", afterFree: true } };
for (const [why, items] of [["none", []], ["one", [plan]], ["more than fifty", Array.from({ length: 52 }, (_, i) => ({ ...plan, planId: `p${i}` }))]] as [string, any[]][]) {
  const file = join(temp, "gate-scheduled.json");
  const store = new GateStore(file);
  store.save(items);
  await (store as any).saving;
  const text = await readFile(file, "utf8");
  add("store", why, { items, text });
}

await rm(temp, { recursive: true, force: true });
writeGolden("gate-hosts", cases);
