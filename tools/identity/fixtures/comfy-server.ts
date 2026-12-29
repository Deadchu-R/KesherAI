/**
 * MD3.1 (docs/RUST_TASKS.md): a recording of what KesherAI says to a ComfyUI server, what it makes of the answers, and
 * how it installs, starts and stops it, as the TypeScript does it today. A scripted server (HTTP and the live
 * connection), scripted programs and downloads, and made-up files in a temporary folder: no program is run and nothing
 * leaves the machine. The pure job reading is in comfy-jobs.ts (K134); this one covers the traffic.
 *
 * Writes `comfy-server.jsonl`; `packages/core/src/comfy-jobs.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `progress`, `generate`, `jobs`, `manager`, `routes`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/comfy-server.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - ComfyUI: HTTP (`/prompt`, `/history`, `/view`, `/queue`, `/interrupt`, `/upload/image`, `/object_info`,
 *   `/system_stats`) and the live connection `/ws` (text messages and preview frames).
 * - New ids, a random seed, the clock and waits, a stop signal.
 * - The manager: run a program (output lines, exit, kill), unpack an archive, download a file, the uv runtime, the
 *   release list, the graphics cards, files and folders, the settings.
 */
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;
let log: unknown[] = [];
// The manager keeps only the start of a long log line, so a long temp path (Windows) would cut the recorded command.
// Work inside the temp folder and name the root by its short relative name, the same length everywhere.
const home = realpathSync.native(await mkdtemp(join(tmpdir(), "comfy-server-")));
const cwd = process.cwd();
process.chdir(home);
mkdirSync("ROOT");
const root = "ROOT";
const BASE = "http://127.0.0.1:8188";
// The spawn record below leaves out what the recording machine already had. Pinned, so the recording is the same on
// every machine (CI runners do not set it).
process.env.PYTHONUNBUFFERED = "1";

/** What the next programs do: output, and the exit code (undefined: keeps running). */
let program: (cmd: string, args: string[]) => { out?: string; err?: string; code?: number } = () => ({ code: 0 });
const children: Array<EventEmitter & { exitCode: number | null; end: (code: number) => void }> = [];
/** What unpacking leaves behind. */
let unpacks: string | undefined = "ComfyUI-0.0.1";
const spawn = (cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}) => {
  const env = Object.fromEntries(Object.entries(opts.env ?? {}).filter(([k]) => /^(UV_|CUDA_|PYTHONUNBUFFERED)/.test(k) && process.env[k] === undefined));
  log.push({ run: cmd, args, ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(Object.keys(env).length ? { env } : {}) });
  const does = cmd === "tar" ? { code: 0 } : program(cmd, args);
  // Unpacking leaves ComfyUI in the folder asked for.
  if (cmd === "tar" && unpacks) {
    const inner = join(args[args.indexOf("-C") + 1]!, unpacks);
    mkdirSync(inner, { recursive: true });
    writeFileSync(join(inner, "main.py"), "# made-up");
    writeFileSync(join(inner, "requirements.txt"), "example");
  }
  // A virtual environment that was made has its Python.
  if (args[0] === "venv" && does.code === 0) {
    const bin = join(args.at(-1)!, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "python"), "made-up");
  }
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    pid: 4000,
    exitCode: null as number | null,
    end(code: number) {
      if (child.exitCode !== null) return;
      child.exitCode = code;
      child.emit("exit", code);
      child.emit("close", code);
    },
    kill(signal?: string) {
      log.push({ kill: signal ?? "SIGTERM" });
      setImmediate(() => child.end(143));
      return true;
    },
  });
  children.push(child);
  setImmediate(() => {
    if (does.out) child.stdout.emit("data", Buffer.from(does.out));
    if (does.err) child.stderr.emit("data", Buffer.from(does.err));
    if (does.code !== undefined) child.end(does.code);
  });
  return child;
};
Object.assign(childProcess, { spawn });
syncBuiltinESMExports();
Object.defineProperty(process, "platform", { value: "linux" });
Math.random = () => 0.5;

interface Answer {
  status?: number;
  json?: unknown;
  bytes?: string;
  type?: string;
  /** Sent on the live connection before this answer. */
  say?: Array<string | object | number[]>;
  /** The caller stops before this answer. */
  abort?: boolean;
}
let answers: Record<string, Answer[]> = {};
let stop = new AbortController();
const sockets: FakeSocket[] = [];
class FakeSocket {
  binaryType = "";
  onmessage?: (ev: { data: unknown }) => void;
  onerror?: () => void;
  constructor(url: string) {
    log.push({ socket: url });
    sockets.push(this);
  }
  close() {
    log.push({ socket: "closed" });
  }
}
Object.assign(globalThis, { WebSocket: FakeSocket });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  let sent: unknown;
  if (typeof init?.body === "string") sent = JSON.parse(init.body);
  else if (init?.body instanceof FormData) sent = await Promise.all([...init.body].map(async ([k, v]) => [k, typeof v === "string" ? v : { name: v.name, text: await v.text() }]));
  log.push({ [init?.method ?? "GET"]: url, ...(sent === undefined ? {} : { body: sent }) });
  const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]!;
  const list = answers[path] ?? [];
  // The last answer for a path stands.
  const a = list.length > 1 ? list.shift()! : list[0];
  if (!a) throw new TypeError("fetch failed");
  for (const m of a.say ?? []) sockets.at(-1)?.onmessage?.({ data: typeof m === "string" ? m : Array.isArray(m) ? new Uint8Array(m).buffer : JSON.stringify(m) });
  if (a.abort) stop.abort();
  return new Response(a.bytes ?? (a.json === undefined ? "nope" : JSON.stringify(a.json)), { status: a.status ?? 200, headers: { "content-type": a.type ?? "application/json" } });
}) as typeof fetch;

const { comfyFrame, comfyMessage, cancelComfy, ComfyUIProvider } = await import("../../../packages/providers/src/index.js").then(async (m) => ({
  ...(await import("../../../packages/providers/src/comfy-progress.js")),
  ComfyUIProvider: m.ComfyUIProvider,
}));
const { ComfyManager } = await import("../../../packages/core/src/comfy-manager.js");
const { cancelComfyJob, readComfyJobs, retryComfyJob } = await import("../../../packages/core/src/comfy-jobs.js");
const { comfyRoutes } = await import("../../../packages/core/src/routes/comfy.js");
// Fastify is core's own dependency: found from there.
const Fastify = createRequire(new URL("../../../packages/core/package.json", import.meta.url))("fastify") as typeof import("../../../packages/core/node_modules/fastify/fastify.js").default;

const settle = async () => {
  for (let quiet = 0, last = log.length; quiet < 6; ) {
    await new Promise((r) => setTimeout(r, 25));
    quiet = log.length === last ? quiet + 1 : 0;
    last = log.length;
  }
};
let cases: Obj[] = [];
const lines: Obj[] = [];
const group = (part: string) => {
  lines.push({ part, cases });
  cases = [];
};
async function run(why: string, script: Record<string, Answer[]>, act: () => unknown): Promise<void> {
  const given = structuredClone(script);
  answers = script;
  log = [];
  stop = new AbortController();
  sockets.length = 0;
  let out: Obj;
  try {
    out = { result: (await act()) ?? null };
  } catch (e) {
    out = { error: (e as Error).message };
  }
  await settle();
  cases.push({ why, ...(Object.keys(given).length ? { script: given } : {}), ...out, ...(log.length ? { calls: log } : {}) });
}
const ok = (json: unknown = {}): Answer => ({ json });

// Progress: one message, one frame.
const mine = "p1";
const messages = [
  "not json", { type: "progress", data: { value: 3, max: 20, prompt_id: mine } }, { type: "progress", data: { value: 1, max: 0 } }, { type: "progress", data: { value: "x", max: 5 } },
  { type: "progress", data: { value: 1, max: 5, prompt_id: "other" } }, { type: "execution_start" }, { type: "executing", data: { node: "3" } }, { type: "executing", data: { node: null } },
  { type: "execution_success" }, { type: "status", data: { status: { exec_info: { queue_remaining: 3 } } } }, { type: "status", data: {} }, { type: "other" }, {},
];
for (const m of messages) {
  const text = typeof m === "string" ? m : JSON.stringify(m);
  for (const promptId of [mine, undefined]) cases.push({ why: "message", text, promptId: promptId ?? null, result: comfyMessage(text, promptId) ?? null });
}
const frame = (event: number, format: number, ...rest: number[]) => [0, 0, 0, event, 0, 0, 0, format, ...rest];
for (const bytes of [frame(1, 1, 255, 216), frame(1, 2, 137, 80), frame(2, 1, 1), frame(1, 1), [0, 0]]) cases.push({ why: "frame", bytes, result: comfyFrame(new Uint8Array(bytes).buffer) ?? null });
cases.push({ why: "frame too big", length: 200_009, result: comfyFrame(new ArrayBuffer(200_009)) ?? null });
group("progress");

// Making a picture, a video and a flow.
const provider = new ComfyUIProvider({ id: "comfy", type: "comfyui", baseUrl: `${BASE}/` });
const names = (node: string, input: string, list: string[]) => ok({ [node]: { input: { required: { [input]: [list] } } } });
const done = (outputs: unknown) => ok({ [mine]: { status: { status_str: "success", completed: true }, outputs } });
const saved = { "9": { images: [{ filename: "example.png", subfolder: "", type: "output" }, { filename: "temp.png", subfolder: "", type: "temp" }] } };
const picture: Answer = { bytes: "PNG-bytes", type: "image/png" };
const progress: unknown[] = [];
const request = { providerModelId: "example.safetensors", prompt: "a paper boat", width: 512, height: 512, steps: 4, seed: 7 };
const files = async (made: Promise<Array<{ data: Uint8Array; mimeType: string; meta?: unknown; filename?: string }>>) => (await made).map((f) => ({ ...f, data: Buffer.from(f.data).toString() }));
await run("healthy", { "/system_stats": [ok()] }, () => provider.checkHealth());
await run("not running", {}, () => provider.checkHealth());
await run("the models", { "/object_info/CheckpointLoaderSimple": [names("CheckpointLoaderSimple", "ckpt_name", ["example.safetensors", "chat/example.gguf", "vae/example.safetensors", "umt5_example.safetensors"])], "/object_info/UNETLoader": [names("UNETLoader", "unet_name", ["video\\wan2.1_t2v_example.safetensors", "other.gguf"])] }, () => provider.listModels());
await run("a picture, watched", {
  "/prompt": [ok({ prompt_id: mine })],
  "/history/p1": [
    { json: {}, say: [{ type: "execution_start" }, { type: "progress", data: { value: 2, max: 4, prompt_id: mine } }, frame(1, 2, 1), { type: "executing", data: { node: null } }] },
    done(saved),
  ],
  "/view": [picture],
}, async () => {
  progress.length = 0;
  const made = await files(provider.generateImage({ ...request, onProgress: (p) => progress.push(p) }));
  return { files: made, progress };
});
await run("a graph with mistakes", { "/prompt": [ok({ prompt_id: mine, node_errors: { "5": "bad" } })] }, () => provider.generateImage(request));
await run("the server refuses", { "/prompt": [{ status: 400, json: { error: "bad" } }] }, () => provider.generateImage(request));
await run("the run fails", { "/prompt": [ok({ prompt_id: mine })], "/history/p1": [ok({ [mine]: { status: { status_str: "error" } } })] }, () => provider.generateImage(request));
await run("never finishes", { "/prompt": [ok({ prompt_id: mine })] }, () => new ComfyUIProvider({ id: "c", type: "comfyui", baseUrl: BASE, options: { timeoutMs: -1 } }).generateImage(request));
await run("stopped while running: interrupted", { "/prompt": [ok({ prompt_id: mine })], "/history/p1": [{ json: {}, abort: true }], "/queue": [ok({ queue_running: [[1, mine]] })], "/interrupt": [ok()] }, () => provider.generateImage(request, stop.signal));
await run("stopped while waiting: taken out", { "/queue": [ok({ queue_running: [] })] }, () => cancelComfy(BASE, mine));
await run("the person's own workflow", { "/prompt": [ok({ prompt_id: mine })], "/history/p1": [done({})] }, () => new ComfyUIProvider({ id: "c", type: "comfyui", baseUrl: BASE, options: { workflow: { "1": { class_type: "Example", inputs: { text: "" } } }, promptNodeId: "1" } }).generateImage(request));
await run("their workflow lacks the node", {}, () => new ComfyUIProvider({ id: "c", type: "comfyui", baseUrl: BASE, options: { workflow: {}, promptNodeId: "9" } }).generateImage(request));
const wan = { "/object_info/CLIPLoader": [names("CLIPLoader", "clip_name", ["umt5_example.safetensors"])], "/object_info/VAELoader": [names("VAELoader", "vae_name", ["wan_2.1_vae.safetensors"])] };
await run("a video", { ...wan, "/prompt": [ok({ prompt_id: mine })], "/history/p1": [done({ "10": { images: [{ filename: "example.webp", subfolder: "KesherAI", type: "output" }] } })], "/view": [{ bytes: "WEBP-bytes", type: "image/webp" }] }, () => files(provider.generateVideo({ providerModelId: "wan.safetensors", prompt: "a paper boat", seconds: 3 })));
await run("video without the text encoder", { ...wan, "/object_info/CLIPLoader": [names("CLIPLoader", "clip_name", [])] }, () => provider.generateVideo({ providerModelId: "wan.safetensors", prompt: "x" }));
await run("a flow with sound and a model file", { "/prompt": [ok({ prompt_id: mine })], "/history/p1": [done({ "1": { audio: [{ filename: "a.flac", subfolder: "", type: "output" }] }, "2": { "3d": [{ filename: "b.glb", subfolder: "3d", type: "output" }] } })], "/view": [{ bytes: "bytes", type: "application/octet-stream" }] }, () => files(provider.runFlow({ "1": { class_type: "Example", inputs: {} } })));
await run("upload", { "/upload/image": [ok({ name: "boat.png", subfolder: "3d" })] }, () => provider.uploadImage(new TextEncoder().encode("bytes"), "boat.png", "3d"));
group("generate");

// The job list and its two buttons, over the same server.
const graph = { "1": { class_type: "CLIPTextEncode", inputs: { text: "a paper boat" } } };
const queue = ok({ queue_running: [[1, "run-1", graph]], queue_pending: [[2, "wait-1", graph]] });
const history = ok({ "old-1": { prompt: [1, "x", graph], outputs: saved, status: { status_str: "success", messages: [] } } });
const env = { url: () => BASE as string | undefined };
await run("the list", { "/queue": [queue], "/history": [history] }, () => readComfyJobs(env));
await run("the list, kesherd answers", {}, () => readComfyJobs({ ...env, kesherd: async () => "[]" }));
await run("the list, server down", {}, () => readComfyJobs(env));
await run("cancel a waiting job", { "/queue": [queue, ok()] }, () => cancelComfyJob(env, "wait-1"));
await run("cancel the running job", { "/queue": [queue], "/interrupt": [{ status: 500 }] }, () => cancelComfyJob(env, "run-1"));
await run("queue a finished job again", { "/history/old-1": [history], "/prompt": [ok()] }, () => retryComfyJob(env, "old-1"));
await run("not while something blocks it", {}, () => retryComfyJob(env, "old-1", () => "A game is running."));
group("jobs");

// The manager.
const own = join(root, "person", "ComfyUI");
let chosen: string | undefined;
let nvidia = false;
let amd = false;
let card: number | undefined;
let download: "done" | "failed" = "done";
const downloads = Object.assign(new EventEmitter(), {
  enqueue(o: unknown) {
    log.push({ download: o });
    setImmediate(() => downloads.emit("update", { id: "d1", status: download, ...(download === "failed" ? { error: "made-up fault" } : {}) }));
    return { id: "d1" };
  },
});
const uvDir = join(root, "uv");
await mkdir(uvDir, { recursive: true });
let uv = true;
const runtimes = {
  install: async (id: string) => void log.push({ runtime: id }),
  paths: async () => (uv ? [uvDir] : []),
};
await writeFile(join(uvDir, "uv"), "made-up");
let manager!: InstanceType<typeof ComfyManager>;
const make = () => (manager = new ComfyManager(join(root, "engines", "comfy"), {
  downloads: downloads as never,
  runtimes: runtimes as never,
  modelsDir: () => join(root, "models"),
  port: () => 8188,
  folder: () => chosen,
  nvidia: async () => nvidia,
  amd: async () => amd,
  gpu: () => card,
  onReady: (url) => void log.push({ ready: url }),
}));
make();
const status = () => manager.status();
const release = { "/repos/comfyanonymous/ComfyUI/releases/latest": [ok({ tag_name: "v0.0.1" })] };
const installed = async () => (await manager.install(), status());
await run("nothing installed", {}, status);
await run("start before install", {}, () => manager.start());
uv = false;
await run("install: no uv", {}, installed);
uv = true;
await run("install: no release list", { "/repos/comfyanonymous/ComfyUI/releases/latest": [{ status: 403 }] }, installed);
download = "failed";
await run("install: the download fails", release, installed);
download = "done";
unpacks = undefined;
await run("install: an empty archive", release, installed);
unpacks = "ComfyUI-0.0.1";
program = (_c, args) => (args[0] === "venv" ? { out: "Creating\n", code: 0 } : { err: "made-up fault\n", code: 1 });
await run("install: packages fail", release, installed);
program = () => ({ out: "line one\nline two\n", code: 0 });
nvidia = true;
await run("install for an NVIDIA card", release, installed);
nvidia = false;
await run("install without a card", release, installed);
await run("the state after it", {}, status);
program = () => ({ out: "To see the GUI\n" });
await run("start on the processor, ready on the second ask", { "/system_stats": [{ status: 503 }, ok()] }, async () => (await manager.start(), status()));
await run("start again does nothing", {}, async () => (await manager.start(), status()));
await run("stop", {}, async () => (await manager.stop(), status()));
await run("stop again does nothing", {}, async () => (await manager.stop(), status()));
make();
nvidia = true;
card = 1;
await run("start on one of two cards", { "/system_stats": [ok()] }, async () => (await manager.start(), await manager.stop(), status()));
nvidia = false;
card = undefined;
make();
await run("never ready", {}, async () => (await manager.start(0).catch(() => undefined), status()));
make();
program = () => ({ err: "made-up traceback\n", code: 1 });
await run("it stops while starting", {}, async () => (await manager.start().catch(() => undefined), status()));
make();
amd = true;
program = (_c, args) => (args[0] === "-c" ? { out: "2.0.0+cpu\n", code: 0 } : args[0] === "pip" ? { code: 0 } : { out: "up\n" });
await run("an AMD card: PyTorch is swapped once", { "/system_stats": [ok()] }, async () => (await manager.start(), await manager.stop(), status()));
make();
program = (_c, args) => (args[0] === "-c" ? { out: "2.0.0+rocm7.2\n", code: 0 } : { out: "up\n" });
await run("an AMD card with ROCm already", { "/system_stats": [ok()] }, async () => (await manager.start(), await manager.stop(), status()));
amd = false;
await mkdir(join(own, "ComfyUI"), { recursive: true });
await writeFile(join(own, "ComfyUI", "main.py"), "# made-up");
await mkdir(join(own, "python_embeded"), { recursive: true });
await writeFile(join(own, "python_embeded", "python.exe"), "made-up");
chosen = own;
make();
program = () => ({ out: "up\n" });
await run("the person's portable copy", { "/system_stats": [ok()] }, async () => (await manager.start(), await manager.stop(), status()));
await run("the file that shares the models", {}, () => readFile(join(root, "engines", "comfy", "kesher_model_paths.yaml"), "utf8"));
group("manager");

// The settings page's routes.
chosen = undefined;
make();
const config = { comfyui: { autoStart: false, port: 8188 } as Obj };
const app = Fastify();
await comfyRoutes(app, { comfy: manager, config, saveConfig: async () => void log.push({ save: "config" }), paths: { root }, kesherd: undefined } as never);
const ask = (why: string, method: "GET" | "PUT" | "POST", url: string, body?: object, from?: string, script: Record<string, Answer[]> = {}) =>
  run(why, script, async () => {
    const res = await app.inject({ method, url, ...(body ? { payload: body } : {}), ...(from ? { remoteAddress: from } : {}) });
    return { method, url, ...(body ? { body } : {}), ...(from ? { from } : {}), status: res.statusCode, answer: res.json() as unknown, config: structuredClone(config) };
  });
await ask("the page", "GET", "/api/comfy");
await ask("the chip, down", "GET", "/api/comfy/live");
await ask("the chip, busy", "GET", "/api/comfy/live", undefined, undefined, { "/queue": [ok({ queue_running: [[1, "a"]], queue_pending: [[2, "b"], [3, "c"]] })] });
await ask("a folder from another device", "PUT", "/api/comfy", { folder: own }, "192.168.7.20");
await ask("start with KesherAI, from another device", "PUT", "/api/comfy", { autoStart: true }, "192.168.7.20");
await ask("a folder without ComfyUI", "PUT", "/api/comfy", { folder: join(root, "none") });
await ask("a wrong port", "PUT", "/api/comfy", { port: 80 });
await ask("folder and port", "PUT", "/api/comfy", { folder: own, port: 8190 });
await ask("forget the folder", "PUT", "/api/comfy", { folder: null });
await ask("stop", "POST", "/api/comfy/stop");
await app.close();
group("routes");

/** Paths under the temporary folder, Windows' separators and new ids differ by machine and run. */
const masked = (v: unknown): unknown => {
  if (typeof v === "string") {
    const quoted = JSON.stringify(root).slice(1, -1);
    // Where the product made a path absolute, the folder in front of ROOT goes too.
    const full = join(home, "ROOT");
    const short = v.split(JSON.stringify(full).slice(1, -1)).join("ROOT").split(full).join("ROOT");
    const at = short.includes(root) ? short.split(quoted).join("ROOT").replace(/\\+/g, "/") : short;
    return at.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>");
  }
  if (Array.isArray(v)) return v.map(masked);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)]));
};
writeGolden("comfy-server", lines.map(masked));
process.chdir(cwd);
await rm(home, { recursive: true, force: true });
