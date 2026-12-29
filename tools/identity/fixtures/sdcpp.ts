/**
 * MD3.3 (docs/RUST_SPLIT.md, MD-07): a recording of what KesherAI does around stable-diffusion.cpp, as the TypeScript
 * does it today: the model list, what a model still needs, the downloads of the engine and of the extra files, LoRAs,
 * the upscaler and the Wan video setup. Scripted releases and Hub answers, a fake download queue, fake programs and
 * made-up files in a temporary folder: no program is run and nothing leaves the machine. Image drawing itself
 * (arguments, run, progress) is K130 (`engines/sdcpp.rs`); only what the parts above add is recorded here.
 *
 * Writes `sdcpp.jsonl`; `packages/core/src/sdcpp.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `pick`, `list`, `requirements`, `install`, `prepare`, `loras`, `upscaler`, `image-setup`, `wan`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/sdcpp.ts`.
 *
 * A case holds what was on disk or set before it (`files`, `gpu`), the `script` of answers, the `result` or `error`,
 * and the host `calls` in order. The model list is recorded sorted (folder order differs between systems).
 *
 * Host calls (what a port of this part must be given):
 * - GitHub's latest release and the Hugging Face file list (HTTP).
 * - The download queue (add, list, wait for the end), unpack an archive, run a program (output, exit, kill).
 * - The graphics card (NVIDIA or not, its memory, its number), files and folders with sizes, the settings.
 */
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;
let log: unknown[] = [];
const root = realpathSync(await fsp.mkdtemp(join(tmpdir(), "sdcpp-")));
const work = join(root, "tmp");
const models = join(root, "models");
const engineDir = join(root, "engines", "sdcpp");
await fsp.mkdir(work, { recursive: true });
const GB = 1024 ** 3;
const MB = 1024 ** 2;

// Files are a few bytes on disk; `sizes` says how big the code is told they are (no 150 MB files).
const sizes = new Map<string, number>();
const realStat = fsp.stat;
Object.assign(fsp, {
  stat: async (p: string) => {
    const s = await realStat(p);
    const size = sizes.get(String(p));
    return size === undefined ? s : Object.assign(s, { size });
  },
});

/** What the next programs do: the output and the exit code. */
let program: { out?: string; code: number; writes?: boolean } = { code: 0, writes: true };
/** What unpacking leaves behind: `sd-cli`, something else, or a failure. */
let unpacks: "engine" | "other" | "fails" = "engine";
const spawn = (cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}) => {
  const env = Object.fromEntries(Object.entries(opts.env ?? {}).filter(([k, v]) => /^(CUDA_|GGML_)/.test(k) && process.env[k] !== v));
  log.push({ run: cmd, args, ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(Object.keys(env).length ? { env } : {}) });
  const unpack = cmd === "tar" || cmd === "unzip";
  if (unpack && unpacks !== "fails") {
    const to = args[args.indexOf(cmd === "tar" ? "-C" : "-d") + 1]!;
    mkdirSync(join(to, "bin"), { recursive: true });
    writeFileSync(join(to, "bin", unpacks === "engine" ? "sd-cli" : "readme.txt"), "made-up");
  }
  const does = unpack ? { code: unpacks === "fails" ? 2 : 0 } : program;
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
  setImmediate(() => {
    if (!unpack) {
      if ("out" in does && does.out) child.stdout.emit("data", Buffer.from(does.out));
      const out = args.indexOf("-o");
      if (out >= 0 && "writes" in does && does.writes) writeFileSync(args[out + 1]!, "made-up picture");
    }
    child.emit("close", does.code);
  });
  return child;
};
let nvidiaSmi = "";
const execFile = (cmd: string, _args: string[], _opts: unknown, done: (e: Error | null, r?: { stdout: string; stderr: string }) => void) =>
  setImmediate(() => (cmd === "nvidia-smi" && nvidiaSmi ? done(null, { stdout: nvidiaSmi, stderr: "" }) : done(new Error("not here"))));
// `promisify(execFile)` must give { stdout, stderr }, as the real one does.
Object.assign(execFile, {
  [Symbol.for("nodejs.util.promisify.custom")]: (cmd: string, args: string[], opts: unknown) =>
    new Promise((resolve, reject) => execFile(cmd, args, opts, (e, r) => (e ? reject(e) : resolve(r)))),
});
Object.assign(childProcess, { spawn, execFile });
// The graphics cards of the model picker come from nvidia-smi alone, never from this computer.
Object.assign(os, { platform: () => "freebsd" });
syncBuiltinESMExports();
Object.defineProperty(process, "platform", { value: "linux" });
Object.defineProperty(process, "arch", { value: "x64" });
// Each case is an hour after the last, so no answer is kept from an earlier one.
let clock = 1_800_000_000_000;
Date.now = () => clock;

interface Answer {
  status?: number;
  json?: unknown;
}
let answers: Record<string, Answer> = {};
const answer = (url: string): Response => {
  log.push({ get: url });
  const a = answers[url];
  if (!a) throw new TypeError("fetch failed");
  return new Response(JSON.stringify(a.json ?? {}), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
};
globalThis.fetch = (async (input: string | URL | Request) => answer(String(input instanceof Request ? input.url : input))) as typeof fetch;

const sd = await import("../../../packages/core/src/sdcpp.js");
const { generateRoutes } = await import("../../../packages/core/src/routes/generate.js");
// Fastify is core's own dependency: found from there.
const Fastify = createRequire(new URL("../../../packages/core/package.json", import.meta.url))("fastify") as typeof import("../../../packages/core/node_modules/fastify/fastify.js").default;
process.env.TMPDIR = process.env.TEMP = process.env.TMP = work;

interface Job {
  id: string;
  dest: string;
  status: string;
  error?: string;
}
/** How a download ends, by its file name; "waits" stays queued until `finish`. */
let outcome: (dest: string) => "done" | "failed" | "cancelled" | "waits" = () => "done";
let jobs: Job[] = [];
let nextId = 0;
const downloads = Object.assign(new EventEmitter(), {
  list: () => jobs.map((j) => ({ ...j })),
  enqueue(req: { url: string; dest: string; size?: number; sha256?: string; label: string }) {
    log.push({ download: req });
    const job: Job = { id: `d${++nextId}`, dest: req.dest, status: "queued" };
    jobs.push(job);
    const end = outcome(req.dest);
    if (end !== "waits") setImmediate(() => finish(job, end));
    return { ...job };
  },
});
function finish(job: Job, end: "done" | "failed" | "cancelled"): void {
  job.status = end;
  if (end === "failed") job.error = "made-up fault";
  if (end === "done") {
    mkdirSync(dirname(job.dest), { recursive: true });
    writeFileSync(job.dest, "made-up");
  }
  downloads.emit("update", { ...job });
}

let gpu: { nvidia: boolean; vramGb?: number; cudaIndex?: number } = { nvidia: false };
const engine = () => new sd.SdEngine(engineDir, () => models, downloads as never, async () => ({ ...gpu }));
let e = engine();

const settle = async () => {
  for (let quiet = 0, last = log.length; quiet < 6; ) {
    await new Promise((r) => setTimeout(r, 20));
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
/** What the next case is told was made before it. */
let given: Array<{ file: string; size?: number }> = [];
async function put(file: string, size?: number): Promise<string> {
  const full = join(root, file);
  await fsp.mkdir(dirname(full), { recursive: true });
  await fsp.writeFile(full, "made-up");
  if (size !== undefined) sizes.set(full, size);
  given.push({ file, ...(size === undefined ? {} : { size }) });
  return full;
}
/** Empties the folders and the queue: each part starts from nothing. */
async function clean(): Promise<void> {
  for (const d of [models, join(root, "engines")]) await fsp.rm(d, { recursive: true, force: true });
  sizes.clear();
  jobs = [];
  given = [];
  outcome = () => "done";
  program = { code: 0, writes: true };
  unpacks = "engine";
  gpu = { nvidia: false };
  nvidiaSmi = "";
  e = engine();
}
async function run(why: string, script: Record<string, Answer>, act: () => unknown): Promise<void> {
  answers = script;
  log = [];
  clock += 3_600_000;
  const before = { ...(given.length ? { files: given } : {}), ...(gpu.nvidia ? { gpu: { ...gpu } } : {}) };
  given = [];
  let out: Obj;
  try {
    out = { result: (await act()) ?? null };
  } catch (err) {
    out = { error: (err as Error).message };
  }
  await settle();
  const left = await fsp.readdir(work);
  cases.push({ why, ...before, ...(Object.keys(script).length ? { script } : {}), ...out, ...(log.length ? { calls: [...log] } : {}), ...(left.length ? { left } : {}) });
}

// The download for each computer, and the family of each model.
const names = [
  "sd-master-0000000-bin-win-cuda12-x64.zip",
  "cudart-sd-bin-win-cu12-x64.zip",
  "sd-master-0000000-bin-win-vulkan-x64.zip",
  "sd-master-0000000-bin-win-avx2-x64.zip",
  "sd-master-0000000-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip",
  "sd-master-0000000-bin-Linux-Ubuntu-24.04-x86_64.zip",
  "sd-master-0000000-bin-Darwin-macOS-26.0-arm64.zip",
];
for (const platform of ["win32", "linux", "darwin", "freebsd"]) {
  for (const arch of ["x64", "arm64"]) {
    for (const nvidia of [true, false]) cases.push({ why: "asset", target: { platform, arch, nvidia }, result: sd.pickSdAssets(names, { platform, arch, nvidia }) ?? null });
  }
}
cases.push({ why: "windows without vulkan or cudart", result: sd.pickSdAssets([names[0]!, names[3]!], { platform: "win32", arch: "x64", nvidia: true }) ?? null });
cases.push({ why: "nothing to take", result: sd.pickSdAssets([], { platform: "linux", arch: "x64", nvidia: false }) ?? null });
cases.push({ why: "release names", names });
for (const file of [
  "wan2.1_t2v_1.3B_fp16.safetensors", "Wan22-example.gguf", "qwen_image_2512-Q4.gguf", "Qwen-Image-Turbo.gguf", "flux1-schnell-Q4_0.gguf", "flux-dev-lightning.gguf",
  "example-xl-turbo.safetensors", "example-distill.ckpt", "example.safetensors", "example.bin", "folder/flux/example.safetensors",
]) {
  const { match: _match, ...family } = sd.familyFor(file);
  cases.push({ why: "family", file, result: family });
}
for (const path of ["mlx-community/example", "org/model-MLX/file.gguf", "org/mlxtral.gguf", "a_mlx.safetensors"]) cases.push({ why: "mlx", path, result: sd.isMlx(path) });
group("pick");

// The model list.
const list = async () => (await e.models()).map((m) => ({ ...m })).sort((a, b) => a.rel.localeCompare(b.rel, "en"));
const provider = () => sd.sdProvider(e);
const listed = async () => (await provider().listModels()).sort((a, b) => a.id.localeCompare(b.id, "en"));
await clean();
await run("no folders", {}, list);
for (const [file, size] of [
  ["models/image/acme/Lite/example-xl.safetensors", 2 * GB],
  ["models/image/acme/flux1-schnell-Q4_0.gguf", 6 * GB],
  ["models/image/acme/example-mlx.safetensors", GB],
  ["models/image/acme/exactly-100mb.ckpt", 100 * MB],
  ["models/image/acme/just-over.ckpt", 100 * MB + 1],
  ["models/image/acme/small.safetensors", 10 * MB],
  ["models/image/acme/mmproj-example.gguf", GB],
  ["models/image/acme/example_vae.safetensors", GB],
  ["models/image/acme/clip_l.safetensors", GB],
  ["models/image/acme/t5xxl-Q8.gguf", GB],
  ["models/image/acme/text-encoder.safetensors", GB],
  ["models/image/acme/notes.txt", GB],
  ["models/other/x/Qwen-Image-Q4.gguf", 4 * GB],
  ["models/other/x/sd-xl/model.safetensors", 3 * GB],
  ["models/other/x/z_image-Q4.gguf", 3 * GB],
  ["models/other/x/sd15.ckpt", 2 * GB],
  ["models/other/x/chat-model.gguf", 3 * GB],
  ["models/chat/x/flux-named-chat.gguf", 3 * GB],
] as const) await put(file, size);
await run("image and other", {}, list);
await run("as the provider lists them", {}, listed);
await run("a model that is gone", {}, () => provider().generateImage!({ providerModelId: "acme/gone.safetensors", prompt: "x", width: 64, height: 64, steps: 1, seed: 1 }));
await run("an MLX model is refused", {}, () => e.generate(join(models, "image", "acme", "example-mlx.safetensors"), { prompt: "x", width: 64, height: 64, steps: 1, seed: 1 }));
group("list");

// What a model needs before it can run.
const flux = "flux1-schnell-Q4_0.gguf";
const qwen = "Qwen-Image-Q4.gguf";
const need = async (file: string) => ({ ...(await e.requirements(file)), ready: await e.ready(join(models, "image", file)) });
await clean();
for (const f of [flux, qwen, "wan2.1_t2v_example.safetensors", "example.safetensors"]) await run(`nothing yet: ${f}`, {}, () => need(f));
await put("engines/sdcpp/tag/bin/SD-CLI");
await run("the engine, in any case of its name", {}, () => need("example.safetensors"));
await put("models/image-support/second-state/FLUX.1-schnell-GGUF/ae.safetensors");
await run("one of three", {}, () => need(flux));
await put("models/image-support/second-state/FLUX.1-schnell-GGUF/clip_l.safetensors");
await put("models/image-support/second-state/FLUX.1-schnell-GGUF/t5xxl-Q8_0.gguf");
await run("all there", {}, () => need(flux));
group("requirements");

// The engine's download.
const releaseUrl = "https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest";
const releaseOf = (files: string[]) => ({ [releaseUrl]: { json: { tag_name: "master-0000000", assets: files.map((name, i) => ({ name, browser_download_url: `https://example.invalid/${name}`, size: 1000 + i })) } } });
const release = releaseOf(names);
const install = async () => e.installEngine();
await clean();
await run("GitHub refuses", { [releaseUrl]: { status: 403 } }, install);
await run("no network", {}, install);
await run("no download for this computer", releaseOf([names[0]!]), install);
outcome = () => "failed";
await run("the download fails", release, install);
outcome = () => "cancelled";
await run("the download is cancelled", release, install);
outcome = () => "done";
unpacks = "fails";
await run("unpacking fails", release, install);
unpacks = "other";
await run("the archive has no sd-cli", release, install);
await clean();
await run("installed, asked twice at once", release, async () => Promise.all([e.installEngine(), e.installEngine()]));
await run("asked again", {}, install);
await clean();
e = engine();
await run("already on disk before this start", {}, async () => (await put("engines/sdcpp/old/sd-cli"), (given = []), e.installEngine()));
await clean();
e.web = (async (url: string) => (log.push({ web: true }), answer(url))) as never;
gpu = { nvidia: true, vramGb: 8, cudaIndex: 0 };
await run("kesherd reads GitHub's list", release, install);
group("install");

// The extra files a model family downloads by itself.
const hub = (repo: string) => `https://huggingface.co/api/models/${repo}/tree/main?recursive=true`;
const tree = (...paths: string[]) => ({ json: paths.map((path, i) => ({ type: "file", path, size: 100 + i, ...(i ? {} : { lfs: { oid: "made-up-sha256", size: 2000 } }) })) });
const fluxHub = { [hub("second-state/FLUX.1-schnell-GGUF")]: tree("ae.safetensors", "clip_l.safetensors", "t5xxl-Q8_0.gguf") };
await clean();
await put("engines/sdcpp/tag/sd-cli");
const prepare = (file: string) => () => e.prepare(join(models, "image", file));
await run("a checkpoint needs nothing", {}, prepare("example.safetensors"));
await run("Flux: three files", fluxHub, prepare(flux));
await run("Flux again: all there", {}, prepare(flux));
await run("the repository lost a file", { [hub("Comfy-Org/Qwen-Image_ComfyUI")]: tree("other.safetensors") }, prepare(qwen));
await run("the Hub limits", { [hub("Comfy-Org/Qwen-Image_ComfyUI")]: { status: 429 } }, prepare(qwen));
outcome = () => "failed";
await run("a file fails: the rest wait for the next ask", { [hub("Comfy-Org/Qwen-Image_ComfyUI")]: tree("split_files/vae/qwen_image_vae.safetensors") }, prepare(qwen));
outcome = () => "waits";
const qwenVae = { [hub("Comfy-Org/Qwen-Image_ComfyUI")]: tree("split_files/vae/qwen_image_vae.safetensors") };
await run("still downloading", qwenVae, prepare(qwen));
await run("asked again while it downloads: nothing new", qwenVae, prepare(qwen));
await run("a picture while it downloads", {}, () => e.generate(join(models, "image", qwen), { prompt: "x", width: 64, height: 64, steps: 1, seed: 1 }));
await run("the download is stopped", {}, async () => finish(jobs.at(-1)!, "cancelled"));
await clean();
await run("nothing installed: the engine first, then the files", { ...release, ...fluxHub }, () =>
  e.generate(join(models, "image", flux), { prompt: "x", width: 64, height: 64, steps: 1, seed: 1 }));
group("prepare");

// LoRAs, over the engine and over its routes.
await clean();
const app = Fastify();
const services = { get sd() { return e; }, config: { activeModels: {} } };
await generateRoutes(app, services as never);
const ask = (why: string, method: "GET" | "POST" | "DELETE", url: string, body?: string, type = "image/png") =>
  run(why, {}, async () => {
    const res = await app.inject({ method, url, ...(body === undefined ? {} : { payload: Buffer.from(body, "latin1"), headers: { "content-type": type } }) });
    const isJson = String(res.headers["content-type"]).startsWith("application/json");
    return { method, url, ...(body === undefined ? {} : { body }), status: res.statusCode, answer: isJson ? (res.json() as unknown) : res.body };
  });
await ask("no folder", "GET", "/api/loras");
for (const [file, size] of [["pixel.safetensors", 10], ["Ink.gguf", 20], ["old.ckpt", 30], ["old.pt", 40], ["notes.txt", 50], ["sub/deep.safetensors", 60]] as const) await put(`models/loras/${file}`, size);
await ask("by name", "GET", "/api/loras");
await ask("delete one", "DELETE", "/api/loras/pixel");
await ask("it is gone", "DELETE", "/api/loras/pixel");
await ask("two files of one name: one goes", "DELETE", "/api/loras/old");
await ask("a path is not a name", "DELETE", "/api/loras/..%2F..%2Fengines");
await ask("the file name is not the name", "DELETE", "/api/loras/Ink.gguf");
await ask("what stays", "GET", "/api/loras");
await put("engines/sdcpp/tag/sd-cli");
await put("models/image/example.safetensors", 200 * MB);
const draw = (prompt: string) => async () => {
  const f = await e.generate(join(models, "image", "example.safetensors"), { prompt, width: 64, height: 64, steps: 2, seed: 3 });
  return { ...f, data: Buffer.from(f.data).toString() };
};
await run("a prompt that names a LoRA", {}, draw("a boat <lora:Ink:0.8>"));
await run("a prompt without one", {}, draw("a boat"));
await fsp.rm(join(models, "loras"), { recursive: true, force: true });
await run("a LoRA named but no folder", {}, draw("a boat <LORA:Ink:0.8>"));
group("loras");

// The upscaler.
await clean();
const upscaled = async () => (await e.upscale(Buffer.from("made-up png"))).toString();
const png = "\x89PNG\r\n\x1a\nmade-up";
await ask("nothing yet", "GET", "/api/images/upscale");
await ask("not a PNG", "POST", "/api/images/upscale", "not a png");
await ask("before setup", "POST", "/api/images/upscale", png);
await run("upscale before setup", {}, upscaled);
outcome = (dest) => (dest.endsWith(".pth") ? "waits" : "done");
await run("setup: the engine, then the model, still downloading", release, async () => void e.prepareUpscaler().catch(() => undefined));
await run("busy", {}, () => e.upscaleStatus());
await run("the model fails", {}, async () => finish(jobs.find((j) => j.dest.endsWith(".pth"))!, "failed"));
await run("not busy after the failure", {}, () => e.upscaleStatus());
outcome = () => "done";
await ask("setup over the route", "POST", "/api/images/upscale/setup", "");
await ask("ready", "GET", "/api/images/upscale");
await run("setup again: nothing to fetch", {}, () => e.prepareUpscaler());
await ask("one picture", "POST", "/api/images/upscale", png);
program = { out: "one\ntwo\nmade-up fault\n", code: 1 };
await ask("the program fails", "POST", "/api/images/upscale", png);
program = { code: 0, writes: false };
await run("it writes nothing", {}, () => upscaled().catch((err: NodeJS.ErrnoException) => Promise.reject(new Error(String(err.code)))));
program = { code: 0, writes: true };
await run("the next one still runs", {}, upscaled);
await app.close();
group("upscaler");

// "Set it up for me" for pictures.
await clean();
for (const vram of [0, 8, 11.9, 12, 24]) cases.push({ why: "pick", vramGb: vram, result: sd.imagePickFor(vram).id });
cases.push({ why: "recommended", result: sd.RECOMMENDED_IMAGE_MODELS });
const config = { activeModels: {} as Record<string, string> };
const media = () => ({ sd: e, downloads: downloads as never, config, modelsDir: () => models, save: async () => void log.push({ save: structuredClone(config.activeModels) }) });
const schnell = sd.RECOMMENDED_IMAGE_MODELS[1];
const picture = async () => ({ ...(await sd.ensureImageModel(media())), pending: sd.imageDownloadPending() });
await put("engines/sdcpp/tag/sd-cli");
await run("the Hub has no such file", { [hub(schnell.repo)]: tree("other.gguf") }, picture);
outcome = (dest) => (dest.endsWith(schnell.file) ? "waits" : "done");
const schnellHub = { [hub(schnell.repo)]: tree(schnell.file, "ae.safetensors", "clip_l.safetensors", "t5xxl-Q8_0.gguf") };
await run("a small computer: Flux starts", schnellHub, picture);
await run("still downloading", {}, picture);
await run("it arrives", {}, async () => (finish(jobs.find((j) => j.dest.endsWith(schnell.file))!, "done"), undefined));
await run("there now", {}, picture);
await clean();
config.activeModels = {};
await put("engines/sdcpp/tag/sd-cli");
nvidiaSmi = "0, Example GPU, 24576, 20000, 8.6\n";
outcome = () => "failed";
const big = sd.RECOMMENDED_IMAGE_MODELS[0];
await run("a big card: Qwen-Image, and it fails", {
  [hub(big.repo)]: tree(big.file),
  [hub("Comfy-Org/Qwen-Image_ComfyUI")]: tree("split_files/vae/qwen_image_vae.safetensors"),
}, picture);
await run("nothing pending after the failure", {}, () => sd.imageDownloadPending());
group("image-setup");

// Video: the model, ComfyUI's files and one clip.
await clean();
config.activeModels = {};
const wan = sd.RECOMMENDED_VIDEO_MODEL;
const wanModel = join(models, "video", wan.repo, wan.file);
const encoder = "umt5-xxl-encoder-Q5_K_M.gguf";
const wanHub = {
  [hub(wan.repo)]: tree(wan.file, "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", "split_files/vae/wan_2.1_vae.safetensors"),
  [hub("city96/umt5-xxl-encoder-gguf")]: tree(encoder),
};
const comfy = () => sd.setupComfyWan({ downloads: downloads as never, modelsDir: () => models });
const video = () => sd.videoStatus(media());
const ensure = () => sd.ensureVideoModel(media());
cases.push({ why: "recommended", result: wan });
await run("ComfyUI: nothing yet", {}, () => sd.comfyWanStatus(models));
await run("video: nothing yet", {}, video);
outcome = () => "waits";
await run("ComfyUI: three downloads", wanHub, comfy);
await run("asked again: they are in the queue", {}, comfy);
await run("one failed: it is asked for again", wanHub, async () => (finish(jobs[1]!, "failed"), comfy()));
await run("one arrived", {}, async () => (finish(jobs[0]!, "done"), sd.comfyWanStatus(models)));
jobs = [];
await run("the repository lost a file", { [hub(wan.repo)]: tree(wan.file) }, comfy);
await clean();
await put("engines/sdcpp/tag/sd-cli");
await run("the Hub has no such file", { [hub(wan.repo)]: tree("other") }, ensure);
outcome = (dest) => (dest === wanModel ? "waits" : "done");
await run("the video model starts", wanHub, ensure);
await run("still downloading", {}, ensure);
await run("the state while it downloads", {}, video);
await run("it arrives and becomes the video model", {}, async () => (finish(jobs.find((j) => j.dest === wanModel)!, "done"), undefined));
await run("ready", {}, video);
await run("the chosen one", {}, ensure);
config.activeModels = { video: join(models, "video", "gone.safetensors") };
await run("the chosen one is gone: the one on disk", {}, ensure);
await clean();
config.activeModels = {};
outcome = () => "waits";
await put(`models/video/${wan.repo}/${wan.file}`);
await run("the model without its files", {}, video);
await run("its extra files start", { ...release, ...wanHub }, ensure);
const own = await put("models/video/own/wan2.1-own.safetensors");
config.activeModels = { video: own };
await run("a chosen model is taken as it is", {}, ensure);
await clean();
config.activeModels = {};
for (const f of ["engines/sdcpp/tag/sd-cli", `models/video/${wan.repo}/${wan.file}`, "models/image-support/Comfy-Org/Wan_2.1_ComfyUI_repackaged/split_files/vae/wan_2.1_vae.safetensors", `models/image-support/city96/umt5-xxl-encoder-gguf/${encoder}`]) await put(f);
const clip = (file: string, seconds?: number) => async () => {
  const f = await e.generateVideo(file, { prompt: "a paper boat", negativePrompt: "blur", seed: 5, ...(seconds === undefined ? {} : { seconds }) });
  return { ...f, data: Buffer.from(f.data).toString() };
};
await run("ready and saved", {}, ensure);
await run("a clip", {}, clip(wanModel));
await run("a long clip is cut to five seconds", {}, clip(wanModel, 30));
await run("not a video model", {}, clip(join(models, "image", "example.safetensors")));
await run("on a card too small for all of it", {}, async () => {
  gpu = { nvidia: true, vramGb: 3, cudaIndex: 1 };
  return clip(wanModel, 1)();
});
group("wan");

/** Paths under the temporary folder, Windows' separators, new ids and the log's date differ by machine and run. */
const masked = (v: unknown): unknown => {
  if (typeof v === "string") {
    const quoted = JSON.stringify(root).slice(1, -1);
    const at = v.includes(root) || v.includes(quoted) ? v.split(quoted).join("ROOT").split(root).join("ROOT").replace(/\\+/g, "/") : v;
    return at.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>");
  }
  if (Array.isArray(v)) return v.map(masked);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)]));
};
writeGolden("sdcpp", lines.map(masked));
await fsp.rm(root, { recursive: true, force: true });
