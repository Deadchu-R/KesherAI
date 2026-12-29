/**
 * MD4.1 (docs/RUST_TASKS.md): a recording of the program arguments and requests of speech, vision and media runs, as
 * the TypeScript makes them today. `execFile`, `spawn` and `fetch` are replaced by stand-ins that only note what they
 * are given and answer from a script, so no program, model or network is used; every file is made up.
 *
 * Writes `media-runs.jsonl`; `packages/core/src/media-runs.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `encoders`, `export`, `range`, `prep` (the phone editor's files), `words` (reading the speech engine's output),
 * `whisper`, `speech` (transcribe, speak, read an attachment) and `vision`. "ROOT" is the recording's own folder,
 * "TMP" the temporary folder, paths are written with "/", and random ids, ports, thread counts and keys are named.
 * The speech parts run as on Linux (names without ".exe") on every computer; speak_text's own voice is played as
 * Windows, macOS and Linux.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/media-runs.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Run a program with arguments, a time limit and environment variables (FFmpeg, whisper-cli, say, espeak-ng,
 *   PowerShell); start one that stays (whisper-server, FFmpeg's sound output) and stop it.
 * - HTTP: the local speech server, a cloud speech service (form), OpenAI speech, the vision server.
 * - Files: the engine and model folders, temporary files, the prep folder, the chat's folder; a file's size and time.
 * - The speech settings and connections, the graphics card (NVIDIA or not), kesherd's voice seam, the asset store,
 *   a free port, a llama.cpp server for vision (model, projector, arguments), the random ids.
 */
import { EventEmitter } from "node:events";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
// The long name: Windows may give the temporary folder by its short one (RUNNER~1), and the tools answer with the long one.
const top = realpathSync.native(await mkdtemp(join(tmpdir(), "media-runs-")));
const realPlatform = process.platform;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value, configurable: true });

// ---------- stand-ins for programs ----------

let log: unknown[] = [];
type Answer = { out?: string; err?: string; fail?: string; code?: string; file?: string | Buffer; chunks?: Buffer[]; exit?: number };
let program: (cmd: string, args: string[]) => Answer = () => ({});
const cp = createRequire(import.meta.url)("node:child_process") as Record<string, unknown>;
cp.execFile = (cmd: string, args: string[], ...rest: unknown[]) => {
  const done = rest.at(-1) as (e: Error | null, out: string, err: string) => void;
  const o = (rest.length > 1 ? rest[0] : {}) as { timeout?: number; env?: Record<string, string> };
  const env = Object.fromEntries(Object.entries(o.env ?? {}).filter(([k]) => k.startsWith("KESHER_TTS_")));
  log.push({ run: cmd, args, ...(o.timeout ? { timeout: o.timeout } : {}), ...(Object.keys(env).length ? { env } : {}) });
  const a = program(cmd, args);
  void (async () => {
    if (a.file !== undefined) await writeFile(args.at(-1)!, a.file);
    done(a.fail ? Object.assign(new Error(a.fail), a.code ? { code: a.code } : {}) : null, a.out ?? "", a.err ?? "");
  })();
  return new EventEmitter();
};
cp.spawn = (cmd: string, args: string[]) => {
  log.push({ spawn: cmd, args });
  const a = program(cmd, args);
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null as number | null, kill: () => void log.push({ kill: cmd }) });
  if (a.chunks || a.exit !== undefined)
    setImmediate(() => {
      for (const c of a.chunks ?? []) child.stdout.emit("data", c);
      if (a.err) child.stderr.emit("data", Buffer.from(a.err));
      child.emit("close", a.exit ?? 0);
    });
  return child;
};
syncBuiltinESMExports();

let web: (url: string, init: { method?: string; headers?: Obj; body?: unknown }) => { status?: number; json?: unknown; text?: string; bytes?: number } = () => ({ status: 404 });
globalThis.fetch = (async (url: string, init: { method?: string; headers?: Obj; body?: unknown } = {}) => {
  const body = init.body instanceof FormData
    ? { form: [...init.body].map(([k, v]) => [k, typeof v === "string" ? v : { name: v.name, type: v.type, bytes: v.size }]) }
    : typeof init.body === "string" ? JSON.parse(init.body) as unknown : undefined;
  log.push({ fetch: url, ...(init.method ? { method: init.method } : {}), ...(init.headers ? { headers: init.headers } : {}), ...(body === undefined ? {} : { body }) });
  const a = web(url, init);
  const status = a.status ?? 200;
  return { ok: status < 300, status, json: async () => a.json ?? {}, text: async () => a.text ?? "", arrayBuffer: async () => new ArrayBuffer(a.bytes ?? 4) };
}) as never;

const media = await import("../../../packages/core/src/media-prep.js");
const out = await import("../../../packages/core/src/media-export.js");
const range = await import("../../../packages/core/src/media-range.js");
const enc = await import("../../../packages/core/src/video-encoder.js");
const whisper = await import("../../../packages/core/src/whisper.js");
const speech = await import("../../../packages/core/src/speech-tools.js");
const vision = await import("../../../packages/core/src/vision-service.js");
const local = await import("../../../packages/core/src/vision-local.js");
const { LlamaEngine } = await import("../../../packages/core/src/llamacpp.js");
const { VISION_MODELS } = await import("../../../packages/shared/src/index.js");

// ---------- naming what differs between runs and computers ----------

const ids = new Map<string, string>();
const named = (value: string, kind: string) => ids.get(value) ?? (ids.set(value, `<${kind}${[...ids.values()].filter((v) => v.startsWith(`<${kind}`)).length + 1}>`), ids.get(value)!);
const temps = [...new Set([realpathSync.native(tmpdir()), realpathSync(tmpdir()), tmpdir()])];
const text = (s: string): string => {
  let t = s.split(top).join("ROOT");
  for (const dir of temps) t = t.split(dir).join("TMP");
  if (t.includes("ROOT") || t.includes("TMP")) t = t.replaceAll("\\", "/");
  return t
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => named(id, "id"))
    .replace(/(kesher-frames-)\d+/g, "$1<pid>")
    .replace(/(127\.0\.0\.1:)(\d+)/g, (_a, host: string, port: string) => host + named(port, "port"));
};
const masked = (v: unknown): unknown => {
  if (typeof v === "string") return text(v);
  if (Array.isArray(v)) {
    const list = v.map(masked);
    for (const flag of ["-t", "--port"]) {
      const at = list.indexOf(flag);
      if (at >= 0 && typeof list[at + 1] === "string") list[at + 1] = flag === "-t" ? "<threads>" : named(list[at + 1] as string, "port");
    }
    return list;
  }
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)]));
  return v;
};
const lines: Obj[] = [];
const keep = (line: Obj) => void lines.push(masked(line) as Obj);
const tried = async (act: () => unknown): Promise<unknown> => {
  try {
    return (await act()) ?? null;
  } catch (e) {
    return { error: (e as Error).message };
  }
};
/** One step: what was asked, what came back, and the programs and requests it made. */
const step = async (what: unknown, act: () => unknown) => {
  log = [];
  const result = await tried(act);
  return { what, result, log: log.splice(0) };
};

// ---------- encoders, export, range ----------

{
  const listing = "Encoders:\n V..... = Video\n V....D libx264   x\n V....D h264_nvenc   x\n V....D h264_vaapi   x\n V..... h264_amf   x\n V....D h264_qsv   x\n V....D h264_videotoolbox   x\n A....D aac   x\n";
  const steps: unknown[] = [];
  for (const platform of ["win32", "darwin", "linux", "other"]) {
    for (const bad of [[], ["h264_nvenc"]] as string[][]) {
      const ran: string[][] = [];
      const picker = new enc.EncoderPicker(async (args) => {
        ran.push(args);
        if (bad.some((b) => args.includes(b))) throw new Error("no card");
        return args.includes("-encoders") ? listing : "";
      }, platform);
      steps.push({ platform, bad, tried: await picker.tried(), picks: await Promise.all(enc.ENCODER_SETTINGS.map(async (s) => [s, await picker.pick(s)])), ran });
    }
  }
  keep({ part: "encoders", listed: [...enc.listedEncoders(listing)], args: enc.VIDEO_ENCODERS.map((e) => ({ encoder: e, at20: enc.encoderArgs(e, 20), at30: enc.encoderArgs(e, 30.4), probe: enc.probeArgs(e) })), steps });
}

{
  const graph = { inputs: ["example/a.mp4", "example/b.m4a"], filter: "[0:v]null[v0];[1:a]anull[a0]", video: "[v0]", audio: "[a0]" };
  const sound = { inputs: ["example/b.m4a"], filter: "[0:a]anull[a0]", audio: "[a0]" };
  const silent = { inputs: ["example/a.mp4"], filter: "[0:v]null[v0]", video: "[v0]" };
  const looks = [undefined, {}, { height: 1080, fps: 60, quality: "high" }, { height: "720", fps: 24, quality: "low" }, { height: 4000, fps: 25, quality: "best" }];
  keep({
    part: "export",
    looks: looks.map((given) => ({ given: given ?? null, look: out.checkLook(given) })),
    args: [graph, sound, silent].flatMap((g) => (["libx264", "h264_vaapi", "h264_nvenc"] as const).map((e) => ({ graph: g, encoder: e, args: out.exportArgs(g as never, "example/out.mp4", out.checkLook({ quality: "high" }), e) }))),
    progress: ["", "frame=1\nout_time_us=500000\n", "out_time_ms=1000000\nout_time_ms=9000000\n", "out_time_us=999999999\n"].map((t) => ({ text: t, at10: out.progressOf(t, 10) ?? null, at0: out.progressOf(t, 0) ?? null })),
  });
}

{
  const folder = join(top, "range");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "example clip.mp4"), "made up");
  await writeFile(join(folder, "example.mp3"), "made up");
  const runner = { run: async (args: string[]) => (log.push({ ffmpeg: args }), void (await writeFile(args.at(-1)!, "jpg"))) };
  const [tool] = range.mediaRangeTools({ runner: async () => runner, assets: { recordOf: async (id: string) => (id === "a1" ? ({ mimeType: "audio/wav" } as never) : undefined), fileOf: () => join(folder, "example.mp3") } });
  const inputs: Obj[] = [
    { path: "example clip.mp4", start: 0, end: 10 }, { path: "example clip.mp4", start: 1.23456, end: 4, frames: 20, audio: true }, { path: "example clip.mp4", start: 0, end: 4, frames: 0 },
    { path: "example.mp3", start: 2, end: 62 }, { asset: "a1", start: 0, end: 1 }, { asset: "gone", start: 0, end: 1 }, { path: "example.mp3", start: 0, end: 601 },
    { path: "example clip.mp4", start: 5, end: 5 }, { path: "example clip.mp4", start: -1, end: 5 }, { path: "example clip.mp4", start: 0, end: 3601 },
  ];
  const steps = [];
  for (const input of inputs) steps.push(await step(input, () => tool!.run(input, { workspace: folder } as never)));
  keep({ part: "range", spec: tool!.spec, frameTimes: [1, 3, 8, 99, 0].map((n) => [n, range.frameTimes({ start: 2, end: 10 }, n)]), clock: [0, 59.6, 61, 3600].map((s) => range.clock(s)), steps });
}

// ---------- the phone editor's files ----------

{
  const folder = join(top, "prep");
  await mkdir(folder, { recursive: true });
  const source = join(folder, "example.bin");
  await writeFile(source, "made-up media bytes");
  await utimes(source, new Date(Date.UTC(2026, 11, 28)), new Date(Date.UTC(2026, 11, 28)));
  const key = await media.mediaKey(source);
  const video = "Input #0\n  Duration: 00:01:05.50, start: 0.0\n  Stream #0:0: Video: h264, yuv420p, 1919x1081, 29.97 fps\n  Stream #0:1: Audio: aac\n";
  const sound = "  Duration: 00:00:03.00\n  Stream #0:0: Audio: mp3\n";
  const mute = "  Duration: 01:10:00.00\n  Stream #0:0: Video: h264, 640x360, 60 fps\n";
  const pcm = Buffer.alloc(1200);
  for (let i = 0; i < 600; i++) pcm.writeInt16LE(((i * 997) % 60000) - 30000, i * 2);
  const steps = [];
  for (const [name, report, encoder] of [["video", video, "libx264"], ["card encoder fails", video, "h264_nvenc"], ["sound", sound, "libx264"], ["picture only, long", mute, "libx264"], ["nothing to read", "not media", "libx264"], ["ffmpeg fails", video, "libx264"]] as const) {
    program = (_cmd, args) => {
      if (args.length === 5 || (args[0] === "-hide_banner" && args.includes("-i") && args.at(-2) === "-i")) return { fail: "exit 1", err: report };
      if (args.at(-1) === "-") return { chunks: [pcm.subarray(0, 301), pcm.subarray(301)] };
      if (name === "ffmpeg fails") return { fail: "exit 1", err: "x".repeat(400) };
      if (args.includes("h264_nvenc")) return { fail: "exit 1", err: "no encoder session" };
      return { file: "made" };
    };
    const dir = join(folder, name.replaceAll(/[^a-z]+/g, "-"));
    const statuses: unknown[] = [];
    const runner = media.ffmpegRunner("ffmpeg");
    const s = await step(name, async () => {
      const { seconds, ...done } = await media.prepare(runner, source, dir, key, (x) => void statuses.push({ step: x.step, ready: x.ready }), { encoder, picker: new enc.EncoderPicker(async () => "", "linux") });
      return { done, timed: Object.keys(seconds ?? {}), kept: !!(await media.readDone(dir, key)), peaks: done.peaks ? [...(await readFile(join(dir, "peaks.bin")))] : null };
    });
    steps.push({ ...s, statuses });
  }
  program = () => ({ out: "example output" });
  steps.push(await step("exec", () => media.ffmpegExec("ffmpeg")(["-hide_banner", "-encoders"])));
  keep({
    part: "prep", key, ids: [key, "../x", "A".repeat(40)].map((id) => media.isPrepId(id)),
    layout: [0.5, 59, 3000, 3001, 20000].map((d) => [d, media.spriteLayout(d)]),
    ranges: [undefined, "bytes=0-", "bytes=-100", "bytes=10-20", "bytes=990-2000", "bytes=1000-", "bytes=20-10", "bytes=-", "items=1-2"].map((h) => [h ?? null, media.parseByteRange(h, 1000) ?? null]),
    steps,
  });
}

// ---------- the speech engine's words ----------

{
  const timed = "[00:00:00.000 --> 00:00:02.500]  Hello example\n[00:00:02.500 --> 00:00:03.000]  [BLANK_AUDIO]\n[00:01:03,200 --> 00:01:05,000]  world .\n[01:00:00.000 --> 01:00:01.000]  later\nplain line\n(music)\n";
  const words = JSON.stringify({ words: [{ word: "Hello", start: 0, end: 1 }, { word: ",", start: 1, end: 1.1 }], segments: [{ words: [{ text: "world", start: 63, end: 64 }, { text: "bad", start: 5, end: 4 }] }] });
  const parts = whisper.speechParts(timed);
  const assets = ["whisper-bin-x64.zip", "whisper-blas-bin-x64.zip", "whisper-cublas-11.8.0-bin-x64.zip", "whisper-cublas-12.4.0-bin-x64.zip", "whisper-bin-Win32.zip"].map((name) => ({ name }));
  keep({
    part: "words", out: timed, clean: whisper.cleanTranscript(timed), timed: whisper.timedTranscript(timed), parts,
    words: [whisper.parseWords(timed), whisper.parseWords(words), whisper.parseWords("{broken")],
    attached: whisper.attachWords(parts, whisper.parseWords(words)),
    supports: ["--max-len N --split-on-word", "--max-len N"].map((h) => whisper.supportsWordTimes(h)),
    detected: ["x auto-detected language: HE (p = 0.9)", "nothing"].map((t) => whisper.detectedLanguage(t) ?? null),
    wav: whisper.wavFrom(new Float32Array([0, 0.5, -0.5, 2, -2])).toString("base64"),
    assets: [whisper.pickWhisperAsset(assets, true), whisper.pickWhisperAsset(assets, false), whisper.pickWhisperAsset(assets.slice(1, 2), false), whisper.pickWhisperAsset([], true)].map((a) => a?.name ?? null),
  });
}

// ---------- whisper ----------

setPlatform("linux");
const engines = join(top, "engines");
const models = join(top, "models");
const sttDir = join(models, "speech-to-text", "ggml-org");
const exe = join(engines, "v1", "whisper-cli");
const wav = whisper.wavFrom(new Float32Array(1600));
await mkdir(dirname(exe), { recursive: true });
await mkdir(sttDir, { recursive: true });
await writeFile(exe, "stand-in");
const downloads = { enqueue: (job: Obj) => (log.push({ download: job }), { id: "d1" }) } as never;
const newWhisper = (nvidia = false, language = "auto") => {
  const w = new whisper.WhisperEngine(engines, () => models, downloads, async () => ({ nvidia }));
  w.language = () => language;
  return w;
};
const speaks = (heard: string, lang = "en") => (_cmd: string, args: string[]): Answer => (args.includes("--help") ? { out: "--max-len N --split-on-word" } : args.includes("-dl") ? { err: `auto-detected language: ${lang} (p = 0.91)` } : { out: heard });
const status = (s: Obj) => ({ engine: s.engine, model: s.model ?? null, recommended: s.recommended });
{
  program = speaks("[00:00:00.000 --> 00:00:01.000]  Example words\n");
  const steps = [];
  const w = newWhisper();
  steps.push(await step("status with no model", async () => status((await w.status()) as never)));
  steps.push(await step("no model yet", () => w.transcribe(wav)));
  await writeFile(join(sttDir, "ggml-small-q5_1.bin"), "stand-in");
  steps.push(await step("status, strong card, Hebrew", async () => status((await newWhisper(true, "he").status()) as never)));
  steps.push(await step("status, strong card", async () => status((await newWhisper(true).status()) as never)));
  steps.push(await step("auto, one model", () => w.transcribe(wav)));
  steps.push(await step("English, with times", () => w.transcribe(wav, "en", ".wav", true)));
  steps.push(await step("an odd language code", () => w.transcribe(wav, "not a code", ".mp3")));
  steps.push(await step("an odd file type", () => w.transcribe(wav, "en", ".m4a")));
  await writeFile(join(sttDir, "ivrit-ai-large-v3-turbo.bin"), "stand-in");
  program = speaks("שלום", "he");
  steps.push(await step("auto hears Hebrew", () => w.transcribe(wav)));
  program = speaks("hello", "en");
  steps.push(await step("auto hears English", () => w.transcribe(wav)));
  program = speaks("[00:00:00.000 --> 00:00:01.000]  Hello example\n");
  steps.push(await step("parts with words", () => w.transcribeParts(wav, "en", true)));
  steps.push(await step("languages of a window", () => w.detectLanguages(wav)));
  program = () => ({ fail: "exit 1", err: "one\ntwo\nthree\nfour\n" });
  steps.push(await step("the engine fails", () => w.transcribe(wav, "en", ".mp3")));
  w.kesherd = { whisper: async (data: Buffer, ext: string, ask: Obj) => (log.push({ kesherd: { bytes: data.length, ext, ask } }), { stdout: "from kesherd", stderr: "auto-detected language: he" }) } as never;
  program = speaks("unused");
  steps.push(await step("kesherd runs it", () => w.transcribe(wav, "auto", ".mp3")));
  steps.push(await step("kesherd, with times", () => w.transcribe(wav, "en", ".wav", true)));

  await writeFile(join(dirname(exe), "whisper-server"), "stand-in");
  const served = newWhisper();
  program = () => ({});
  web = (url) => (url.endsWith("/inference") ? { json: { text: "  from the server ", detected_language: "EN", language_probabilities: { en: 0.8, he: 0.2 } } } : {});
  steps.push(await step("the speech server", () => served.transcribe(wav, "en")));
  steps.push(await step("the speech server, Hebrew", () => served.transcribe(wav, "he")));
  steps.push(await step("the speech server, auto", () => served.transcribe(wav)));
  steps.push(await step("languages by the server", () => served.detectLanguages(wav)));
  steps.push(await step("quick", () => served.quick(wav, "en")));
  steps.push(await step("close", () => served.closeServers()));
  await rm(join(dirname(exe), "whisper-server"));
  keep({ part: "whisper", steps });
}

// ---------- speech tools ----------

{
  const folder = join(top, "speech");
  await mkdir(folder, { recursive: true });
  for (const name of ["example.mp3", "example.m4a", "example.mp4", "notes.txt"]) await writeFile(join(folder, name), "made-up sound");
  web = (url) => (url.includes("transcriptions") ? { json: { text: " cloud words " } } : url.includes("/audio/speech") ? { bytes: 6 } : { status: 404 });
  const engine = { status: async () => ({ engine: true, model: "example" }), transcribe: async (data: Buffer, language: string, ext: string, timestamps: boolean) => (log.push({ whisper: { bytes: data.length, language, ext, timestamps } }), "local words"), detectLanguages: async () => undefined };
  const settings = { stt: "auto", language: "auto" };
  let providers: Obj[] = [];
  let kesherdVoice = false;
  const deps = {
    whisper: engine as never,
    speech: () => settings,
    providers: () => providers as never,
    ffmpeg: async () => "ffmpeg",
    get kesherdVoice() {
      return kesherdVoice ? ({ systemVoice: async (said: string, path: string) => (log.push({ kesherd: { said, path } }), `${path}.wav`) } as never) : undefined;
    },
  };
  const [transcribe, speak] = speech.speechTools(deps);
  const ctx = { workspace: folder };
  program = (cmd, args) => (args.includes("-vf") && args.some((a) => a.includes("scene")) ? { err: "pts_time:4.0\npts_time:4.2\npts_time:30\n" } : args.includes("-frames:v") ? { file: "jpg" } : args.length === 3 ? { fail: "exit 1", err: "  Duration: 00:01:00.00" } : args.includes("-ar") ? { file: "RIFF made" } : {});
  const steps = [];
  const groq = { id: "groq", apiKey: "example-made-up-key" };
  const openai = { id: "openai", apiKey: "example-made-up-key", baseUrl: "http://speech.example.test/v1/" };
  steps.push(await step("local, mp3", () => transcribe!.run({ path: "example.mp3", language: "he", timestamps: true }, ctx as never)));
  steps.push(await step("through FFmpeg", () => transcribe!.run({ path: "example.m4a" }, ctx as never)));
  steps.push(await step("not a recording", () => transcribe!.run({ path: "notes.txt" }, ctx as never)));
  providers = [groq];
  steps.push(await step("auto keeps local when it is ready", () => transcribe!.run({ path: "example.mp3" }, ctx as never)));
  settings.stt = "cloud:groq";
  steps.push(await step("cloud chosen", () => transcribe!.run({ path: "example.mp3", language: "en" }, ctx as never)));
  settings.stt = "cloud:openai";
  steps.push(await step("cloud with no key", () => transcribe!.run({ path: "example.mp3" }, ctx as never)));
  settings.stt = "auto";
  steps.push(await step("read a video", async () => {
    const r = await speech.readMedia(deps, join(folder, "example.mp4"), 3);
    return { ...r, frames: r.frames.length };
  }));
  keep({ part: "speech", spec: [transcribe!.spec, speak!.spec], frameTimes: [[60, [], 4], [60, [10, 11, 30, 59.9], 4], [600, [1, 100, 200, 300, 400, 500], 3], [0, [1], 4], [10, [], 0]].map(([s, scenes, n]) => ({ seconds: s, scenes, n, at: speech.frameTimes(s as number, scenes as number[], n as number) })), steps });

  const spoken = [];
  program = () => ({});
  for (const platform of ["win32", "darwin", "linux"]) {
    setPlatform(platform);
    providers = [];
    spoken.push({ platform, ...(await step("own voice", () => speak!.run({ text: "Hello from an example", name: "greeting!?" }, ctx as never))) });
  }
  program = () => ({ fail: "spawn ENOENT", code: "ENOENT" });
  spoken.push(await step("no voice installed", () => speak!.run({ text: "Hello", name: "a" }, ctx as never)));
  spoken.push(await step("no FFmpeg", () => speech.toWav(join(folder, "example.m4a"))));
  kesherdVoice = true;
  spoken.push(await step("kesherd's voice", () => speak!.run({ text: "x".repeat(10), name: "b" }, ctx as never)));
  providers = [openai];
  spoken.push(await step("OpenAI voice", () => speak!.run({ text: "Hello", name: "c", voice: "onyx" }, ctx as never)));
  spoken.push(await step("OpenAI voice, long text", () => speak!.run({ text: "y".repeat(4100), name: "d" }, ctx as never)));
  web = () => ({ status: 500, text: "e".repeat(300) });
  spoken.push(await step("OpenAI refuses", () => speak!.run({ text: "Hello", name: "e" }, ctx as never)));
  spoken.push(await step("nothing to say", () => speak!.run({ text: "  " }, ctx as never)));
  keep({ part: "speak", steps: spoken });
}

// ---------- vision ----------

{
  setPlatform(realPlatform);
  const key = new Map<object, number>();
  LlamaEngine.prototype.load = async function (this: InstanceType<typeof LlamaEngine>, model: string, why: unknown) {
    const { dir, binaryPath, version, port, args, label, parallel, mtpDraft, gpuPlan } = (this as never as { opts: Obj & { gpuPlan?: () => Promise<unknown> } }).opts;
    key.set(this, key.size + 1);
    log.push({ load: model, why, engine: { dir, binaryPath, version: version ?? null, port: named(String(port), "port"), args, label, parallel, mtpDraft, ...(gpuPlan ? { plan: await gpuPlan() } : {}) } });
    Object.defineProperty(this, "apiKey", { value: `<key${key.size}>` });
    Object.defineProperty(this, "baseUrl", { value: `http://127.0.0.1:${port}` });
  };
  LlamaEngine.prototype.stop = async function (reason?: string) {
    log.push({ stop: reason ?? null });
  };
  const files = [
    "/example/a/Qwen3-VL-8B-Q4.gguf", "/example/a/mmproj-F16.gguf", "/example/a/mmproj-Q8-x.gguf", "/example/b/gemma-4-12b.gguf", "/example/b/mmproj.gguf", "/example/c/ui-tars-1.5.gguf",
    "/example/d/Qwen2.5-VL-7B.gguf", "/example/d/mmproj-long-name-f16.gguf", "/example/e/plain-chat.gguf", "C:\\example\\f\\other-model.gguf", "C:\\example\\f\\mmproj-x.gguf",
  ];
  const root = join(top, "vision");
  const config: { computer: { visionModel?: string; visionGpu?: number }; engines: Obj; heavyDir: string } = { computer: {}, engines: {}, heavyDir: root };
  let binary: string | undefined = undefined;
  const service = new vision.VisionService({
    paths: { models: join(root, "models"), root, engines: join(root, "engines") },
    config: config as never,
    gpus: async () => [{ index: 0, name: "Example Card", vramGb: 24 }, { index: 1, name: "Example Card 2", vramGb: 12 }] as never,
    downloads: {} as never,
    binary: () => binary,
  });
  web = () => ({ json: { choices: [{ message: { content: "a made-up answer" }, logprobs: { content: [{ token: "a", logprob: -0.1 }] } }] } });
  const model = VISION_MODELS[0]!;
  const steps = [];
  steps.push(await step("nothing installed", async () => ({ installed: await service.refresh(), model: service.model() ?? null, missing: service.missing() })));
  steps.push(await step("plan with nothing", () => service.plan({ system: "s", user: "u" })));
  const local1 = join(root, "models", "example", "Qwen3-VL-example.gguf");
  await mkdir(dirname(local1), { recursive: true });
  await writeFile(local1, "stand-in");
  await writeFile(join(dirname(local1), "mmproj-example-f16.gguf"), "stand-in");
  steps.push(await step("a model on the computer", async () => ({ installed: await service.refresh(), model: service.model(), found: service.localFound(), without: service.withoutProjector() })));
  steps.push(await step("no engine", () => service.plan({ system: "s", user: "u" })));
  binary = "/example/llama-server";
  steps.push(await step("plan, text only", () => service.plan({ system: "Be short.", user: "What is here?" })));
  steps.push(await step("plan with a picture", () => service.plan({ system: "", user: "And now?", image: { data: Buffer.from("png"), mimeType: "image/jpeg" }, maxTokens: 12 })));
  config.computer.visionGpu = 1;
  config.engines.llamaVersion = "b1234";
  steps.push(await step("moved to the second card", () => service.plan({ system: "s", user: "u" })));
  web = () => ({ status: 500, text: "broken" });
  steps.push(await step("the server refuses", () => service.plan({ system: "s", user: "u" })));
  steps.push(await step("unload", async () => (await service.unload(), service.status())));
  keep({
    part: "vision",
    pick: local.pickLocalVision(files),
    coords: files.map((f) => [f, local.visionCoordsOf(f) ?? null]),
    hub: [["x/mmproj-Q8.gguf", "x/mmproj-F16.gguf"], ["b-long.gguf", "a.gguf"], []].map((paths) => vision.pickHubFile(paths.map((path) => ({ path })) as never, "gguf")?.path ?? null),
    saved: [["a/b\\..\\evil name.gguf", false], ["..hidden", false], ["", false], ["m/clip.mmproj", true], ["MMPROJ-x.gguf", true]].map(([p, proj]) => [p, proj, vision.savedName(p as string, proj as boolean)]),
    catalog: model.id,
    steps,
  });
}

setPlatform(realPlatform);
await rm(top, { recursive: true, force: true });
writeGolden("media-runs", lines);
process.exit(0);
