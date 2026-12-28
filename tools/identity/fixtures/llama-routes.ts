/**
 * MD2.1 (docs/RUST_TASKS.md): a recording of what the engine, cluster, model-file and processor routes (K61 to K63,
 * K72, K73) answer, what they change in the settings and what they ask of the computer, as the TypeScript does it
 * today. A made-up computer with two graphics cards, a made-up engine, made-up model files in a temporary folder and a
 * clock of the recording's own: no program is run and nothing leaves the machine.
 *
 * Writes `llama-routes.jsonl`; `packages/core/src/llama-routes.scenarios.test.ts` holds it to the TypeScript. One line
 * per group: `engine`, `settings`, `cluster`, `files`, `moe`, `processor`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/llama-routes.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The engine: status, load, stop, install, fail, note, the setters, its help text, a fit preview, a llama-bench run.
 * - The computer: graphics cards, processor and memory, free disk space, the clock, the games signal.
 * - Settings: read, change, save. Model files: list, read a header, delete, move, the folders of other apps.
 * - HTTP: the running engine (speed test), the model hub, the releases of llama.cpp.
 * - Services: paired devices, the download queue, saved speeds, the chats' activity, the CPU models, the light profile,
 *   the processor's temperature, speech, search and picture services (model jobs).
 */
import childProcess from "node:child_process";
import { realpathSync } from "node:fs";
import fsPromises, { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const GB = 1024 ** 3;

let log: unknown[] = [];
const root = realpathSync(await mkdtemp(join(tmpdir(), "llama-routes-")));
const home = join(root, "home");
const data = join(root, "data");

// The made-up computer, in place before anything that reads it is imported.
for (const k of Object.keys(process.env)) if (/^(OLLAMA|HF_|HUGGING|LMSTUDIO|LM_STUDIO|XDG_|GPT4ALL|JAN_|COMFY)/i.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local") });
const refuse = (cmd: string) => {
  log.push({ program: cmd, refused: true });
  throw Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" });
};
const smi = "0, NVIDIA Example 24G, 24576, 20000, 8.6\n1, NVIDIA Example 12G, 12288, 11000, 8.6\n";
const execFile = Object.assign((cmd: string) => refuse(cmd), {
  [promisify.custom]: async (cmd: string) => (cmd === "nvidia-smi" ? { stdout: smi, stderr: "" } : refuse(cmd)),
});
Object.assign(childProcess, { execFile, spawn: refuse, exec: refuse, fork: refuse, execFileSync: refuse, spawnSync: refuse, execSync: refuse });
Object.assign(os, {
  platform: () => "darwin",
  homedir: () => home,
  cpus: () => Array.from({ length: 16 }, () => ({ model: "Example CPU 16-Core" })),
  availableParallelism: () => 16,
  totalmem: () => 64 * GB,
  freemem: () => 48 * GB,
});
fsPromises.statfs = (async () => ({ bsize: 4096, blocks: (1000 * GB) / 4096, bavail: (500 * GB) / 4096 })) as never;
syncBuiltinESMExports();
Object.defineProperty(process, "platform", { value: "darwin" });
Object.defineProperty(process, "arch", { value: "arm64" });
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) {
    if (a.length) super(...(a as [number]));
    else super(T0);
  }
  static override now() {
    return T0;
  }
} as DateConstructor;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const sent = typeof init?.body === "string" ? (JSON.parse(init.body) as Obj) : undefined;
  log.push({ fetch: url, ...(sent ? { body: sent } : {}) });
  if (url === "http://engine.example.com/completion") return json({ timings: { predicted_n: 200, predicted_ms: 4000, prompt_per_second: 512.4 } });
  if (url === "http://engine.example.com/v1/chat/completions") return json({ choices: [{ message: { content: "42" } }] });
  if (/api\.github\.com/.test(url)) {
    const release = { tag_name: "b2000", assets: [{ name: "llama-b2000-bin-macos-arm64.tar.gz", size: 1000, browser_download_url: "https://github.example.com/llama.tar.gz" }] };
    return json(url.endsWith("/latest") ? release : [release]);
  }
  return json({ error: "not found" }, 404);
}) as typeof fetch;

// Fastify is core's own dependency: found from there.
const Fastify = createRequire(new URL("../../../packages/core/package.json", import.meta.url))("fastify") as typeof import("../../../packages/core/node_modules/fastify/fastify.js").default;
const { ProviderRegistry } = await import("../../../packages/providers/src/index.js");
const { KesherConfigSchema } = await import("../../../packages/core/src/config.js");
const { modelRoutes } = await import("../../../packages/core/src/routes/models.js");
const { moeTuneRoutes } = await import("../../../packages/core/src/routes/moe-tune.js");
const { cpuPoolRoutes } = await import("../../../packages/core/src/routes/cpu-pool.js");
const { lightProfileRoutes } = await import("../../../packages/core/src/routes/light-profile.js");
const { cpuTempRoutes } = await import("../../../packages/core/src/routes/cpu-temp.js");
const { buildGguf } = await import("./llama-routes-gguf.js");

const models = join(data, "models");
const bin = join(data, "engines", "llama", "llama-server");
const otherFolder = join(root, "other-app");
const chat = join(models, "chat", "example", "small", "example-7b-Q4_K_M.gguf");
const big = join(models, "chat", "example", "moe", "example-moe-Q4_K_M.gguf");
const split = (n: number) => join(models, "chat", "example", "split", `example-split-Q4-0000${n}-of-00002.gguf`);
const other = join(otherFolder, "example-other-Q4.gguf");
const notModel = join(models, "chat", "example", "notes.txt");
const gguf = buildGguf({ blocks: 40, experts: 128, used: 8, expertTensorBytes: 9000, otherTensorBytes: 1000, withTokens: true });
async function file(path: string, head: Buffer | string, size?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, head);
  if (size) await truncate(path, size);
}
await file(bin, "made-up engine");
await file(chat, "GGUF", 60 * 1024 ** 2);
await file(big, Buffer.concat([gguf.buf, Buffer.alloc(gguf.size - gguf.buf.length)]));
await file(split(1), "GGUF-part-one");
await file(split(2), "GGUF-part-two");
await file(notModel, "not a model");
await file(other, "GGUF-other");
await mkdir(home, { recursive: true });

/** A made-up engine: what the routes see of the real one, every call noted. */
const state: Obj = { installed: true, running: false, binaryPath: bin, version: "b1000", log: ["KesherAI: made-up engine log", "offloading 33 layers to GPU", "other line"] };
const help = "--spec-type draft-mtp --lookup-cache-static --moe-cache-mib";
let busyJob: Obj | undefined;
const call = (name: string, ...args: unknown[]) => void log.push({ engine: name, ...(args.length ? { args } : {}) });
const engine = {
  status: () => ({ ...state, ...(busyJob ? { job: busyJob } : {}) }),
  async load(path: string, why: unknown) {
    call("load", path, why);
    Object.assign(state, { running: true, modelPath: path });
  },
  async stop(reason?: string) {
    call("stop", ...(reason ? [reason] : []));
    state.running = false;
    delete state.modelPath;
  },
  note: (text: string) => call("note", text),
  fail: (e: Error) => call("fail", e.message),
  setParallel: (v: unknown) => call("setParallel", v),
  setMtpDraft: (v: unknown) => call("setMtpDraft", v ?? null),
  setLookup: (v: unknown) => call("setLookup", v ?? null),
  setRamCache: (v: unknown) => call("setRamCache", v ?? null),
  setKindSlots: (v: unknown) => call("setKindSlots", v ?? null),
  setFitTarget: (v: unknown) => call("setFitTarget", v ?? null),
  setKvType: (v: unknown) => call("setKvType", v ?? null),
  setKvAuto: (v: unknown) => call("setKvAuto", v ?? null),
  setDraftModel: (v: unknown) => call("setDraftModel", v ?? null),
  async fitPreview(path: string) {
    call("fitPreview", path);
    return { gpus: [{ name: "Example", usedMiB: 100 }], layers: 33, ctx: 8192 };
  },
  async serverHelp() {
    call("serverHelp");
    return help;
  },
  async bench(path: string, kv: string, depths: number[]) {
    call("bench", path, kv, depths);
    return JSON.stringify(depths.flatMap((n_depth, i) => [{ type_k: kv, n_depth, n_prompt: 512, n_gen: 0, avg_ts: 900 - i * 100, gpu_info: "NVIDIA Example 24G" }, { type_k: kv, n_depth, n_prompt: 0, n_gen: 128, avg_ts: kv === "f16" ? 28 - i : 30 - i }]));
  },
  async benchRaw(args: string[]) {
    call("benchRaw", args);
    return "";
  },
  async track(_phase: string, message: string, run: () => Promise<unknown>) {
    call("track", message);
    return run();
  },
  baseUrl: "http://engine.example.com/v1",
  apiKey: "example-engine-key",
};

const config = KesherConfigSchema.parse({});
config.engines.llamaServerPath = bin;
config.engines.llamaVersion = "b1000";
config.engines.llamaBuild = "b1000, Vulkan";
config.modelFolders = [{ folder: otherFolder, source: "Example app" }];
let activity: Record<string, string> = {};
let playing: string[] = [];
let cpuModels: Obj | undefined = undefined;
const speeds = new Map<string, unknown>();
const pool = {
  async describe(role: string) {
    log.push({ pool: "describe", role });
  },
  status: () => ({ playing: false, stopped: false, roles: [{ role: "translator", state: "loaded", model: "example-translator" }] }),
  async unload(role: string) {
    log.push({ pool: "unload", role });
    return role === "translator";
  },
};
const temp = (name: string, more: Obj = {}) => async () => {
  log.push({ cpuTemp: name });
  return { installed: true, running: name === "start", ...more };
};
const services = {
  paths: { root: data, models, engines: join(data, "engines") },
  config,
  engine,
  registry: new ProviderRegistry(),
  autodetected: new Set<string>(),
  async saveConfig() {
    log.push({ save: "config" });
  },
  registerEngineProvider: () => log.push({ registry: "engine provider" }),
  guard: { touch: (id: string) => void log.push({ guard: "touch", id }) },
  downloads: {
    enqueue: (o: unknown) => (log.push({ download: o }), { id: "d1" }),
    cancel: (id: string) => (log.push({ downloadCancel: id }), true),
    list: () => [],
  },
  devices: {
    status: () => ({ devices: [{ id: "me", me: true, name: "Example PC", online: true, profile: { battery: true } }, { id: "peer", name: "Example laptop", online: false }] }),
    peer: () => undefined,
  },
  library: { summary: (id: string) => (id === "c1" ? { runOn: "this" } : undefined) },
  conversations: { activity: () => activity },
  gameSignal: {
    playing: async () => playing,
    blocksLocal: () => false,
    active: () => playing.length > 0,
    view: () => ({ active: playing.length > 0, apps: playing }),
  },
  speeds: {
    get: async (name: string) => speeds.get(name),
    record: async (name: string, n: number, ms: number) => void (log.push({ speed: name, n, ms }), speeds.set(name, { tps: (n / ms) * 1000 })),
  },
  localModels: async () => [{ path: chat }],
  sd: { status: () => ({ installed: false }), progress: () => undefined },
  comfy: { status: () => ({ running: false, installed: false }), stop: async () => undefined, start: async () => undefined },
  whisper: { status: async () => ({ engine: false, model: undefined, busy: false, localPossible: true, recommended: { label: "Example small", sizeGb: 0.5 } }) },
  kokoro: { status: () => ({ ready: false, busy: false, sizeMb: 350, voices: [] }) },
  semantic: { status: () => ({ usable: false, phase: "idle", model: { name: "Example embed", sizeGb: 0.3 } }), onComputer: async () => undefined },
  f5Hebrew: { status: async () => ({ installed: false, phase: "idle", sizeGb: 2 }) },
  get cpuModels() {
    return cpuModels;
  },
  cpuBench: undefined as Obj | undefined,
  lightProfile: { status: () => ({ on: false, enabled: true, apps: [], why: [], unloaded: [], chatOnCpu: false }), tick: async () => void log.push({ lightProfile: "tick" }) },
  cpuTemp: { status: () => ({ installed: false, running: false }), install: temp("install"), start: temp("start"), stop: temp("stop"), uninstall: temp("remove") },
};
const s = services as never;

const app = Fastify();
await modelRoutes(app, s);
await cpuPoolRoutes(app, s);
await lightProfileRoutes(app, s);
await cpuTempRoutes(app, s);
/** The tuning routes again, with a scripted measuring run. */
const tuned = Fastify();
await moeTuneRoutes(tuned, s, {
  spawn: async (args) => {
    log.push({ bench: args });
    return { code: 0, stdout: JSON.stringify([{ n_prompt: 512, n_gen: 0, avg_ts: 900 }, { n_prompt: 0, n_gen: 128, avg_ts: 30 }]), stderr: "" } as never;
  },
  reload: async (path) => void log.push({ reload: path }),
});

/** Waits for the work a route left running. */
async function settle(): Promise<void> {
  for (let quiet = 0, last = log.length; quiet < 8; ) {
    await new Promise((r) => setTimeout(r, 25));
    quiet = log.length === last ? quiet + 1 : 0;
    last = log.length;
  }
}
const diff = (a: unknown, b: unknown): unknown => {
  if (JSON.stringify(a) === JSON.stringify(b)) return undefined;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(b)) return b === undefined ? "<removed>" : b;
  const out: Obj = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = diff((a as Obj)[k], (b as Obj)[k]);
    if (d !== undefined) out[k] = d;
  }
  return out;
};

let cases: Obj[] = [];
async function ask(why: string, method: "GET" | "PUT" | "POST" | "DELETE", url: string, body?: unknown, o: { from?: string; app?: typeof app; headers?: Record<string, string> } = {}): Promise<unknown> {
  log = [];
  const before = JSON.parse(JSON.stringify(config)) as unknown;
  const res = await (o.app ?? app).inject({ method, url, ...(body === undefined ? {} : { payload: body as object }), ...(o.from ? { remoteAddress: o.from } : {}), ...(o.headers ? { headers: o.headers } : {}) });
  await settle();
  const type = String(res.headers["content-type"] ?? "");
  const answer = type.includes("json") ? (res.json() as unknown) : res.rawPayload.length > 200 ? { bytes: res.rawPayload.length, starts: res.rawPayload.subarray(0, 4).toString("latin1") } : res.body;
  const changed = diff(before, JSON.parse(JSON.stringify(config)));
  const headers = Object.fromEntries(["content-range", "content-length", "content-disposition", "etag"].flatMap((h) => (res.headers[h] && !type.includes("json") ? [[h, res.headers[h]]] : [])));
  cases.push({ why, method, url, ...(body === undefined ? {} : { body }), ...(o.from ? { from: o.from } : {}), status: res.statusCode, answer, ...(Object.keys(headers).length ? { headers } : {}), ...(changed === undefined ? {} : { changed }), ...(log.length ? { calls: log } : {}) });
  return answer;
}
const lines: Obj[] = [];
const group = (part: string) => {
  lines.push({ part, cases });
  cases = [];
};
const q = encodeURIComponent;
const FAR = { from: "192.168.7.20" };

// K61: the engine.
await ask("the engine's state", "GET", "/api/engines/llamacpp");
await ask("check the graphics card", "GET", "/api/engines/gpu-check");
await ask("the cards and what they would do", "GET", "/api/engines/gpus?modelGb=18");
await ask("a wrong mode", "PUT", "/api/engines/gpus", { mode: "none" });
await ask("a wrong screen-reading card", "PUT", "/api/engines/gpus", { vision: 99 });
await ask("use both, split", "PUT", "/api/engines/gpus", { mode: "all", use: [0, 1], split: [2, 1], main: 0, vision: 1 });
await ask("back to the usual", "PUT", "/api/engines/gpus", { mode: "auto", use: null, split: null, main: null, vision: -1 });
await ask("one card for both is refused", "PUT", "/api/engines/gpu-split", { chat: 0, comfy: 0 });
await ask("chat on one card, pictures on the other", "PUT", "/api/engines/gpu-split", { chat: 0, comfy: 1 });
await ask("all together", "PUT", "/api/engines/gpu-split", { chat: null, comfy: null });
await ask("the day rule", "GET", "/api/engines/load-rules");
await ask("the day rule, not a yes or no", "PUT", "/api/engines/load-rules", { noDayLoads: "no" });
await ask("loads by day allowed", "PUT", "/api/engines/load-rules", { noDayLoads: false });
await ask("automatic setup", "GET", "/api/engines/auto-setup");
await ask("a wrong starter size", "PUT", "/api/engines/auto-setup", { autoModelGb: -3 });
await ask("a wrong switch", "PUT", "/api/engines/auto-setup", { autoInstall: 1 });
await ask("a starter model up to 20 GB", "PUT", "/api/engines/auto-setup", { autoInstall: false, autoModelGb: 20 });
await ask("no starter model", "PUT", "/api/engines/auto-setup", { autoModelGb: 0 });
await ask("a model outside the folders", "POST", "/api/engines/llamacpp/load", { modelPath: join(root, "elsewhere.gguf") });
await ask("not a GGUF file", "POST", "/api/engines/llamacpp/load", { modelPath: notModel });
await ask("load a model", "POST", "/api/engines/llamacpp/load", { modelPath: chat });
await ask("nothing beside", "GET", "/api/engines/beside");
await ask("beside: the main one", "POST", "/api/engines/beside/load", { modelPath: chat });
await ask("beside: outside the folders", "POST", "/api/engines/beside/load", { modelPath: join(root, "elsewhere.gguf") });
await ask("beside: not a GGUF file", "POST", "/api/engines/beside/load", { modelPath: notModel });
await ask("stop beside", "POST", "/api/engines/beside/stop");
await ask("the router model", "GET", "/api/model-router/router");
state.binaryPath = undefined;
await ask("the router needs the engine first", "POST", "/api/model-router/router/setup");
state.binaryPath = bin;
await ask("stop by hand", "POST", "/api/engines/llamacpp/stop");
await ask("install when it is there already", "POST", "/api/engines/llamacpp/install");
await ask("a newer engine", "GET", "/api/engines/llamacpp/update");
busyJob = { phase: "loading", message: "made-up step" };
await ask("no update while busy", "POST", "/api/engines/llamacpp/update");
busyJob = undefined;
await ask("nothing to skip", "POST", "/api/models/setup/skip");
group("engine");

// K62: model settings, checks and setup.
await ask("a wrong number of chats", "PUT", "/api/engines/llamacpp/settings", { parallel: 9 });
await ask("wrong guesses ahead", "PUT", "/api/engines/llamacpp/settings", { mtpDraft: 99 });
await ask("wrong lookup", "PUT", "/api/engines/llamacpp/settings", { lookup: "on" });
await ask("wrong RAM cache", "PUT", "/api/engines/llamacpp/settings", { ramCache: 1 });
await ask("wrong slot switch", "PUT", "/api/engines/llamacpp/settings", { kindSlots: 1 });
await ask("wrong memory to leave", "PUT", "/api/engines/llamacpp/settings", { fitTargetMiB: 10 });
await ask("wrong context memory", "PUT", "/api/engines/llamacpp/settings", { kvType: "f8" });
await ask("wrong automatic context memory", "PUT", "/api/engines/llamacpp/settings", { kvAuto: "yes" });
await ask("a draft model that is not listed", "PUT", "/api/engines/llamacpp/settings", { draftModel: other });
await ask("all of them", "PUT", "/api/engines/llamacpp/settings", { parallel: 3, mtpDraft: 4, lookup: false, ramCache: false, kindSlots: true, fitTargetMiB: 4096, kvType: "f16", kvAuto: false, draftModel: chat });
await ask("back to the defaults", "PUT", "/api/engines/llamacpp/settings", { mtpDraft: null, lookup: null, ramCache: null, kindSlots: null, fitTargetMiB: null, kvType: null, kvAuto: null, draftModel: null });
await ask("a model's settings, outside", "GET", `/api/models/load-settings?path=${q(join(root, "x.gguf"))}`);
await ask("a model's settings, none yet", "GET", `/api/models/load-settings?path=${q(chat)}`);
await ask("wrong settings", "PUT", "/api/models/load-settings", { path: chat, settings: { ctx: 3 } });
await ask("save settings", "PUT", "/api/models/load-settings", { path: chat, settings: { ctx: 16384, kv: "q8_0", flash: "on", extra: ["--temp", "0.4"], samplingOff: true }, reload: true });
await ask("empty settings remove them", "PUT", "/api/models/load-settings", { path: chat, settings: {} });
await ask("what will fit", "POST", "/api/models/fit", { modelPath: chat });
await ask("asked again within a minute", "POST", "/api/models/fit", { modelPath: chat });
await ask("fit: not a GGUF file", "POST", "/api/models/fit", { modelPath: notModel });
await ask("speed test", "POST", "/api/models/benchmark", { modelPath: chat });
await ask("speed test: not a GGUF file", "POST", "/api/models/benchmark", { modelPath: notModel });
busyJob = { phase: "loading", message: "made-up step" };
await ask("speed test while busy", "POST", "/api/models/benchmark", { modelPath: chat });
await ask("model test while busy", "POST", "/api/models/harness", { modelPath: chat });
busyJob = undefined;
await ask("model test: outside", "GET", `/api/models/harness?path=${q(join(root, "x.gguf"))}`);
await ask("model test: none yet", "GET", `/api/models/harness?path=${q(chat)}`);
await ask("calibrations so far", "GET", "/api/models/calibrate");
activity = { c1: "running" };
await ask("no calibration while a chat answers", "POST", "/api/models/calibrate", { modelPath: chat });
activity = {};
await ask("calibration: not a GGUF file", "POST", "/api/models/calibrate", { modelPath: notModel });
await ask("calibrate", "POST", "/api/models/calibrate", { modelPath: chat });
await ask("how calibration went", "GET", "/api/models/calibrate");
await ask("stop calibration", "POST", "/api/models/calibrate/stop");
await ask("the start-here list", "GET", "/api/models/recommended");
await ask("best model per task", "GET", "/api/models/picks");
await ask("a pick without a job", "POST", "/api/models/picks/apply", { id: "x" });
await ask("a pick that is not there", "POST", "/api/models/picks/apply", { id: "x", task: "code" });
await ask("an unknown model", "POST", "/api/models/recommended/none/run");
await ask("set up nothing", "POST", "/api/models/setup", { ids: [] });
await ask("set up: the wrong media kind", "POST", "/api/models/setup/media/sound");
await ask("the other kinds of model", "GET", "/api/models/kinds");
await ask("what to set up, in English", "GET", "/api/models/jobs");
await ask("what to set up, in Hebrew, from another device", "GET", "/api/models/jobs?lang=he", undefined, FAR);
group("settings");

// K63: other computers.
await ask("my computers", "GET", "/api/cluster/status?modelGb=30&heavy=1&conversation=c1");
await ask("my computers, trying a choice", "GET", "/api/cluster/status?modelGb=bad&runOn=auto");
await ask("the helper is off", "GET", "/api/cluster/rpc");
config.devices.share = false;
await ask("no helping without sharing", "POST", "/api/cluster/rpc/start", {});
config.devices.share = true;
state.binaryPath = undefined;
await ask("no helping without the engine", "POST", "/api/cluster/rpc/start", {});
state.binaryPath = bin;
await ask("no rpc-server beside the engine", "POST", "/api/cluster/rpc/start", { peerBuild: "b1000", allowIps: ["192.168.7.20"] });
await ask("another build on the other computer", "POST", "/api/cluster/rpc/start", { peerBuild: "b999" });
await ask("stop helping", "POST", "/api/cluster/rpc/stop");
group("cluster");

// K72: model files.
await ask("the model files", "GET", "/api/models/local");
const phone = (await ask("models for the phone", "GET", "/api/models/phone")) as Array<{ id: string }>;
await ask("a part of a model", "GET", `/api/models/phone/${phone[0]?.id}`, undefined, { headers: { range: "bytes=0-999" } });
await ask("past the end", "GET", `/api/models/phone/${phone[0]?.id}`, undefined, { headers: { range: `bytes=${60 * 1024 ** 2}-` } });
await ask("no such model", "GET", "/api/models/phone/none");
await ask("vision: not ours", "GET", `/api/models/vision?path=${q(other)}`);
await ask("vision: what the repository offers", "GET", `/api/models/vision?path=${q(chat)}`);
await ask("vision: nothing to download", "POST", "/api/models/vision", { path: chat });
await ask("delete: another app's model", "POST", "/api/models/delete", { path: other });
await ask("delete: no such file", "POST", "/api/models/delete", { path: join(models, "chat", "none.gguf") });
state.modelPath = split(2);
await ask("delete: a part is loaded", "POST", "/api/models/delete", { path: split(1) });
delete state.modelPath;
await ask("delete a split model", "POST", "/api/models/delete", { path: split(1) });
await ask("the folders", "GET", "/api/models/folders");
await ask("scan, from another device", "POST", "/api/models/scan", undefined, FAR);
await ask("folders, from another device", "PUT", "/api/models/folders", { folders: [] }, FAR);
await ask("a folder that is not there", "PUT", "/api/models/folders", { folders: [{ folder: join(root, "none") }] });
await ask("move, from another device", "POST", "/api/models/move", { from: otherFolder }, FAR);
await ask("move from an unknown folder", "POST", "/api/models/move", { from: root });
await ask("move another app's models here", "POST", "/api/models/move", { from: otherFolder });
await ask("how the move went", "GET", "/api/models/move");
await ask("stop a move", "DELETE", "/api/models/move");
await ask("heavy folder, from another device", "POST", "/api/heavy", { dir: root }, FAR);
await ask("heavy folder: not a full path", "POST", "/api/heavy", { dir: "there" });
await ask("stop the copy", "DELETE", "/api/heavy");
await ask("restart is the person's", "POST", "/api/heavy/restart", {});
await ask("a new download folder", "PUT", "/api/models/folders", { modelsDir: join(root, "downloads") });
await ask("back to the usual folder", "PUT", "/api/models/folders", { modelsDir: null, folders: [] });
group("files");

// K73: tuning, the processor's models, the light profile and the temperature.
const on = { app: tuned };
await ask("what the engine supports", "GET", `/api/models/spec-support?path=${q(big)}`, undefined, on);
await ask("support: outside", "GET", `/api/models/spec-support?path=${q(join(root, "x.gguf"))}`, undefined, on);
await ask("the expert models", "GET", "/api/models/moe-catalog", undefined, on);
await ask("tunings so far", "GET", "/api/models/moe-tune", undefined, on);
await ask("tune: not text", "POST", "/api/models/moe-tune", { modelPath: 5 }, on);
await ask("tune: outside", "POST", "/api/models/moe-tune", { modelPath: join(root, "x.gguf") }, on);
await ask("tune: not a GGUF file", "POST", "/api/models/moe-tune", { modelPath: notModel }, on);
await ask("tune: a header that cannot be read", "POST", "/api/models/moe-tune", { modelPath: chat }, on);
await ask("plan only", "POST", "/api/models/moe-tune", { modelPath: big, ctx: 16384 }, on);
playing = ["Example Game"];
await ask("no measuring while a game runs", "POST", "/api/models/moe-bench", { modelPath: big }, on);
playing = [];
await ask("measure two splits", "POST", "/api/models/moe-bench", { modelPath: big, values: [20, 40, 99] }, on);
await ask("how the run went", "GET", "/api/models/moe-tune", undefined, on);
await ask("stop measuring", "POST", "/api/models/moe-bench/stop", {}, on);
await ask("processor models not here", "GET", "/api/cpu-pool");
await ask("unload: unknown role", "POST", "/api/cpu-pool/unload", { role: "none" });
await ask("stop process: a bad id", "POST", "/api/cpu-pool/stop-process", { pid: -1 });
await ask("stop process: not available", "POST", "/api/cpu-pool/stop-process", { pid: 12 });
await ask("measure: not available", "POST", "/api/cpu-pool/bench");
await ask("last measure", "GET", "/api/cpu-pool/bench");
await ask("Hebrew check: off", "POST", "/api/cpu-pool/hebrew-check");
await ask("Hebrew check so far", "GET", "/api/cpu-pool/hebrew-check");
await ask("processor settings", "PUT", "/api/cpu-pool", { enabled: false, pinCcd: true, keepLoaded: false, translatorDevice: "gpu", maxGenerating: 9, ramBudgetMb: 10, idleWatchdog: -5, idleChat: 30.4, idleGate: 9999, idleTranslator: 7, idleEmbeddings: "no" });
cpuModels = { pool, procs: async () => [{ pid: 12, name: "llama-server", ramMb: 100 }], kind: () => "llama", pinnable: () => false, enabled: () => true, stopProc: async (pid: number) => pid === 12, complete: async () => "made-up" };
await ask("processor models", "GET", "/api/cpu-pool");
await ask("keep loaded off unloads", "PUT", "/api/cpu-pool", { keepLoaded: false, ramBudgetMb: 0 });
await ask("stop a process", "POST", "/api/cpu-pool/stop-process", { pid: 12 });
await ask("stop KesherAI's own", "POST", "/api/cpu-pool/stop-process", { pid: 13 });
await ask("unload the translator", "POST", "/api/cpu-pool/unload", { role: "translator" });
await ask("the light profile", "GET", "/api/light-profile");
await ask("light profile, from another device", "PUT", "/api/light-profile", { enabled: false }, FAR);
playing = ["Example Game"];
await ask("light profile settings", "PUT", "/api/light-profile", { enabled: false, unloadGpu: false, releaseMinutes: 100000 });
playing = [];
await ask("the temperature", "GET", "/api/cpu-temp");
await ask("temperature: from another device", "POST", "/api/cpu-temp/start", undefined, FAR);
await ask("temperature: install and start", "POST", "/api/cpu-temp/install");
await ask("temperature: stop", "POST", "/api/cpu-temp/stop");
await ask("temperature: remove", "POST", "/api/cpu-temp/remove");
group("processor");

/** Paths under the temporary folder, hashes of them and Windows' separators differ by machine. */
const masked = (v: unknown, key = ""): unknown => {
  if (typeof v === "string") {
    const at = v.includes(root) || v.includes(encodeURIComponent(root)) ? v.split(encodeURIComponent(root)).join("ROOT").split(root).join("ROOT").replace(/%2F|%5C/gi, "/").replace(/\\/g, "/") : v;
    return (key === "name" ? at.replace(/\\/g, "/") : at).replace(/\b[0-9a-f]{16}\b/g, "<id>");
  }
  if (Array.isArray(v)) return v.map((x) => masked(x));
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x, k)]));
};
await app.close();
await tuned.close();
writeGolden("llama-routes", lines.map((l) => masked(l)));
await rm(root, { recursive: true, force: true });
