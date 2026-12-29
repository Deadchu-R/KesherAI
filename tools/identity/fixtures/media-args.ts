/**
 * TO4.1 (docs/RUST_TASKS.md): a recording of the program arguments of the video, audio, image and 3D tools as the
 * TypeScript builds them today: FFmpeg's argument lists (export, proxy, sprite, peaks, ranges, cuts, chapters, live
 * stream, encoder probe), the lists the chat's video tools and `media_range` actually pass, and what the ComfyUI media
 * tools set in their graphs. FFmpeg and ComfyUI are fakes: no media program runs, the files hold made-up bytes.
 * The picture engine (sd.cpp) and the speech engines have their own recordings (`engine-*.ts`).
 *
 * Writes `media-args.jsonl`; `packages/core/src/media-args.scenarios.test.ts` holds it to the TypeScript. The chat's
 * folder is `<ws>`, the temporary folder `<tmp>`; process ids, clock values, random names and seeds are placeholders.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/media-args.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Starting a program with an argument list and a working folder; its error text, its output.
 * - Files: stat, read, write, rename, remove, temporary names (process id, clock, uuid).
 * - The FFmpeg path, the platform (which card encoders), random seeds.
 * - ComfyUI: a flow's state, setting it up, running it with edits and an upload.
 * - Saving a made file as an asset; the English translation of a prompt.
 */
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { PassThrough } from "node:stream";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const require = createRequire(import.meta.url);
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];

/** What the fake FFmpeg was started with since the last `take()`. */
let started: Array<{ program: string; args: string[]; cwd?: string }> = [];
/** Its answers: the text on stderr, and whether the next run with `[0:a]` in it fails for lack of sound. */
let silentVideo = false;
let sideways = false;
const info = () => `Input #0\n  Duration: 00:00:10.00, start: 0.000000\n  Stream #0:0: Video: h264, yuv420p, ${sideways ? "1080x1920" : "1920x1080"}, 30 fps\n  Stream #0:1: Audio: aac, 48000 Hz\n`;
function ran(program: string, args: string[], cwd?: string): { error?: Error; stderr: string } {
  started.push({ program, args: [...args], ...(cwd ? { cwd } : {}) });
  if (silentVideo && args.join(" ").includes("[0:a]")) return { error: new Error("failed"), stderr: "Stream specifier ':a' matches no streams." };
  const out = args.at(-1)!;
  // What it "makes": a few made-up bytes, so the callers find their file.
  if (isAbsolute(out)) writeFileSync(out, "made-up media");
  return { stderr: info() };
}
const childProcess = require("node:child_process");
childProcess.execFile = (program: string, args: string[], options: any, done?: any) => {
  const cb = typeof options === "function" ? options : done;
  const r = ran(program, args, typeof options === "object" ? options.cwd : undefined);
  setImmediate(() => cb(r.error ?? null, "", r.stderr));
  return new EventEmitter();
};
childProcess.spawn = (program: string, args: string[], options: any) => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, kill: () => true });
  const r = ran(program, args, options?.cwd);
  setImmediate(() => {
    child.stderr.end(r.stderr);
    child.stdout.end(args.at(-1) === "-" ? Buffer.alloc(64) : "", () => setImmediate(() => child.emit("close", r.error ? 1 : 0)));
  });
  return child;
};
syncBuiltinESMExports();

const { checkLook, exportArgs, progressOf } = await import("../../../packages/core/src/media-export.js");
const { VIDEO_ENCODERS, encoderArgs, hardwareOrder, liveEncoderArgs, probeArgs } = await import("../../../packages/core/src/video-encoder.js");
const { streamArgs } = await import("../../../packages/core/src/remote-video.js");
const { audioProxyArgs, durationOf, ffmpegRunner, pcmArgs, prepare, proxyArgs, spriteArgs, spriteLayout } = await import("../../../packages/core/src/media-prep.js");
const { checkRange, frameArgs, frameTimes, mediaRangeTools, rangeAudioArgs } = await import("../../../packages/core/src/media-range.js");
const { addChapters, chapterArgs, chapterMeta, chaptersOf } = await import("../../../packages/core/src/video-chapters.js");
const { checkSegments, cutArgs, extractSound, findScenes, findSilences, sceneArgs, silenceArgs, soundArgs } = await import("../../../packages/core/src/video-cut.js");
const { videoEditTools } = await import("../../../packages/core/src/video-edit-tools.js");
const { toWav } = await import("../../../packages/core/src/speech-tools.js");
const { flowTools } = await import("../../../packages/core/src/chat-tools-media.js");

const root = await realpath(await mkdtemp(join(tmpdir(), "media-args-")));
const ws = join(root, "ws");
await mkdir(ws, { recursive: true });
for (const f of ["clip.mp4", "tall.mp4", "song.wav", "voice.mp3"]) await writeFile(join(ws, f), "made-up media");
/** A 16×32 PNG header: enough for the picture's shape. */
await writeFile(join(ws, "tall.png"), Buffer.from("89504e470d0a1a0a0000000d49484452000000100000002008060000", "hex"));
await writeFile(join(ws, "wide.png"), Buffer.from("89504e470d0a1a0a0000000d49484452000000200000001008060000", "hex"));

const temp = await realpath(tmpdir());
const slashes = (s: string) => s.replace(/<(?:ws|tmp|root)>[^\s"',;:\]]*/g, (p) => p.replaceAll("\\", "/"));
const tidyText = (s: string) => {
  let out = s;
  for (const [real, name] of [[ws, "<ws>"], [root, "<root>"], [temp, "<tmp>"], [tmpdir(), "<tmp>"]] as const) out = out.replaceAll(real, name);
  return slashes(out)
    .replace(/kesher-(frames|chap)-\d+-(\d{10,})?/g, (_m, what: string, clock?: string) => `kesher-${what}-<pid>-${clock ? "<now>" : ""}`)
    .replace(/kesher-audio-[0-9a-f-]{36}/g, "kesher-audio-<id>")
    .replace(/\.tmp-[0-9a-f]{8,}/g, ".tmp-<id>");
};
const tidy = (v: unknown): unknown => {
  if (v === undefined) return null;
  return JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" ? tidyText(x) : x));
};
const cases: unknown[] = [];
const add = (fn: string, why: string, data: Record<string, unknown>) => cases.push(tidy({ fn, why, ...data }));
const take = () => {
  const out = started;
  started = [];
  return out;
};
async function tried(fn: () => unknown): Promise<{ out?: unknown; error?: string }> {
  try {
    return { out: await fn() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

// Encoders.
for (const platform of ["win32", "darwin", "linux", "other"]) add("hardwareOrder", platform, { out: hardwareOrder(platform) });
for (const enc of VIDEO_ENCODERS) add("encoder", enc, { file: encoderArgs(enc, 25.4), probe: probeArgs(enc), live: liveEncoderArgs(enc, 4000), png: streamArgs(enc, "image/png", 90), jpeg: streamArgs(enc, "image/jpeg", 8000) });

// Editor export.
const graph = { inputs: ["/example/a.mp4", "/example/b.wav"], filter: "[0:v]null[v];[1:a]anull[a]", video: "[v]", audio: "[a]" } as any;
for (const given of [{}, { height: 1080, fps: 60, quality: "high" }, { height: 5000, fps: "24", quality: "low" }]) add("checkLook", JSON.stringify(given), { out: checkLook(given) });
add("export", "picture and sound", { args: exportArgs(graph, "/example/out.mp4", checkLook({})) });
add("export", "on a graphics card", { args: exportArgs(graph, "/example/out.mp4", checkLook({ quality: "high", height: 1080 }), "h264_vaapi") });
add("export", "sound only", { args: exportArgs({ ...graph, video: undefined } as never, "/example/out.m4a", checkLook({})) });
add("progress", "lines", { out: [progressOf("out_time_us=2500000\nout_time_ms=5000000\n", 10), progressOf("frame=1", 10) ?? null, progressOf("out_time_us=99000000", 10), progressOf("out_time_us=1", 0) ?? null] });

// Preparing a file for the editor.
for (const d of [0, 12.5, 600, 7200]) {
  const layout = spriteLayout(d);
  add("sprite", `${d} s`, { layout, args: spriteArgs("/example/in.mp4", "/example/sprite.jpg", layout) });
}
add("proxy", "a video", { x264: proxyArgs("/example/in.mp4", "/example/proxy.mp4", 30), card: proxyArgs("/example/in.mp4", "/example/proxy.mp4", 0, "h264_nvenc"), audio: audioProxyArgs("/example/in.wav", "/example/proxy.m4a"), pcm: pcmArgs("/example/in.wav") });
add("duration", "from FFmpeg's text", { out: [durationOf(info()), durationOf("no")] });
{
  const status: unknown[] = [];
  const done = await prepare(ffmpegRunner("ffmpeg"), join(ws, "clip.mp4"), join(root, "prep"), "example-id", (s) => status.push(s.step));
  const { seconds: _s, ...rest } = done as any;
  add("prepare", "a video, through the runner", { status, done: rest, started: take() });
}

// A stretch of a file.
for (const [a, b] of [[1, 2.5], ["0", "0.05"], [-1, 2], [0, 100_000], ["x", 2]]) add("checkRange", `${a}..${b}`, await tried(() => checkRange(a, b)));
add("range", "arguments", { times: [frameTimes({ start: 1, end: 9 }, 4), frameTimes({ start: 0, end: 1 }, 0), frameTimes({ start: 0, end: 100 }, 99).length], frame: frameArgs("/example/in.mp4", 2.5, "/example/f.jpg"), audio: rangeAudioArgs("/example/in.mp4", { start: 1, end: 3.25 }, "/example/a.wav") });
const range = mediaRangeTools({ runner: async () => ffmpegRunner("ffmpeg") })[0]!;
const ctx = { workspace: ws, signal: new AbortController().signal } as any;
for (const [why, input] of [
  ["a video's frames", { path: "clip.mp4", start: 1, end: 5, frames: 2 }],
  ["frames and sound", { path: "clip.mp4", start: 0, end: 2, frames: 1, audio: true }],
  ["a sound file", { path: "voice.mp3", start: 2, end: 4 }],
  ["an unknown made file", { asset: "nope", start: 0, end: 1 }],
  ["too long for sound", { path: "song.wav", start: 0, end: 700 }],
] as const) {
  const r = await tried(async () => {
    const out = (await range.run({ ...input }, ctx)) as any;
    return { output: out.output, images: out.images?.length ?? 0 };
  });
  add("media_range", why, { input, ...r, started: take() });
}

// Cuts.
add("checkSegments", "cleaned", { out: checkSegments([{ from: "0", to: 2.00049, speed: 2, volume: 0.5, into: { kind: "nope" } }, { from: 3, to: 4, src: 1 }], 1) });
for (const [why, given] of [["none", []], ["too short", [{ from: 1, to: 1.05 }]], ["a clip not sent", [{ from: 0, to: 1, src: 2 }]], ["too fast", [{ from: 0, to: 1, speed: 9 }]], ["too loud", [{ from: 0, to: 1, volume: 3 }]]] as const) add("checkSegments", why, await tried(() => checkSegments(given)));
const keys = [{ t: 0, v: 0 }, { t: 1, v: 1 }];
const two = [{ from: 0, to: 2 }, { from: 4, to: 6.5 }];
const cut = (why: string, ...args: any[]) => tried(() => (cutArgs as any)("/example/in.mp4", "/example/out.mp4", ...args)).then((r) => add("cutArgs", why, { args: args, ...r }));
await cut("two stretches", two, true);
await cut("no sound in the file", two, false);
await cut("speed, volume, opacity", [{ from: 0, to: 4, speed: 2, volume: 0.25, opacity: keys }], true);
await cut("sound instead, burnt subtitles, a tall shape", two, true, "/example/voice.wav", "subs.srt", "9:16");
await cut("music that ducks", two, true, undefined, undefined, undefined, { file: "/example/song.wav", start: 1, volume: 0.6, fadeIn: 1, fadeOut: 2, duck: true });
await cut("added clips and a fade", [{ from: 0, to: 2 }, { from: 0, to: 3, src: 1 }, { from: 0, to: 2, src: 2 }], true, undefined, undefined, undefined, undefined, { clips: [{ file: "/example/b.mp4", kind: "video", audio: true }, { file: "/example/c.png", kind: "image", audio: false }], frame: { w: 1280, h: 720, fps: 30 } }, 0.5);
await cut("size, rate and quality", two, true, undefined, undefined, undefined, undefined, undefined, 0, [], { height: 2160, fps: 60, quality: "small" });
await cut("an unknown shape", two, true, undefined, undefined, "3:2");
add("soundArgs", "the sound as WAV", { args: soundArgs("/example/in.mp4", "/example/out.wav"), scenes: sceneArgs("/example/in.mp4", 0.305), silences: silenceArgs("/example/in.mp4", -30.4, 1.26) });
for (const [why, run] of [
  ["extract the sound", () => extractSound("ffmpeg", "/example/in.mp4", join(root, "out.wav"))],
  ["find scenes", () => findScenes("ffmpeg", "/example/in.mp4", 7)],
  ["find silences", () => findSilences("ffmpeg", "/example/in.mp4", -100, 0)],
  ["to a WAV for speech", async () => (await toWav("/example/talk.mov", async () => "ffmpeg")).length],
] as Array<[string, () => Promise<unknown>]>) add("run", why, { ...(await tried(run)), started: take() });

// Chapters.
const markers = [{ t: 2, label: "One = first; #1" }, { t: 6, label: "" }, { t: 99, label: "past the end" }];
add("chapters", "from markers", { chapters: chaptersOf(markers, 10), meta: chapterMeta(chaptersOf(markers, 10)), none: chaptersOf([], 10), args: chapterArgs("/example/in.mp4", "/example/meta.txt", "/example/out.mp4") });
{
  const file = join(ws, "chapters.mp4");
  await writeFile(file, "made-up media");
  add("chapters", "written into a file", { ...(await tried(() => addChapters("ffmpeg", file, markers, 10))), started: take() });
}

// The chat's video tools.
const videoTools = new Map(videoEditTools({ ffmpeg: async () => "ffmpeg" }).map((t) => [t.spec.name, t]));
async function videoTool(why: string, name: string, input: Record<string, unknown>, o: { silent?: boolean; tall?: boolean } = {}): Promise<void> {
  silentVideo = !!o.silent;
  sideways = !!o.tall;
  const t = videoTools.get(name)!;
  const r = await tried(async () => {
    const out = (await t.run(input, ctx)) as any;
    return out;
  });
  add("videoTool", why, { tool: name, input, ...o, ...r, started: take() });
  silentVideo = sideways = false;
}
await videoTool("a speed ramp", "video_speed_ramp", { video: "clip.mp4", start: 2, end: 6, ramp: "hero" });
await videoTool("a speed ramp from keys", "video_speed_ramp", { video: "clip.mp4", ramp: [{ t: 0, v: 1 }, { t: 1, v: 2 }] });
await videoTool("a ramp that is not one", "video_speed_ramp", { video: "clip.mp4", ramp: "zigzag" });
await videoTool("ripple delete", "video_ripple_delete", { video: "clip.mp4", ranges: [{ start: 1, end: 2 }, { start: 8, end: 9 }] });
await videoTool("music under the voice", "video_duck_music", { video: "clip.mp4", music: "song.wav", volume: 0.4, depth: 12 });
await videoTool("turned and flipped", "video_orient", { video: "clip.mp4", turn: 90, flip_h: true });
await videoTool("straightened", "video_crop", { video: "clip.mp4", angle: 3 });
await videoTool("cropped to square, a tall video", "video_crop", { video: "tall.mp4", ratio: "1:1", left: 5 }, { tall: true });
await videoTool("chapters", "video_chapters", { video: "clip.mp4", markers: [{ time: 3, name: "Middle" }] });
await videoTool("trim, a video without sound", "video_trim", { video: "clip.mp4", start: 1, end: 4 }, { silent: true });
await videoTool("not a video", "video_trim", { video: "song.wav", start: 1 });
await videoTool("missing", "video_orient", { video: "none.mp4", turn: 90 });

// ComfyUI's media tools: what each sets in its graph.
let state = { ready: true, downloading: false, missingGb: 3.5, installed: true, allowed: true };
const flowRuns: unknown[] = [];
const made: Record<string, [string, string]> = { sfx: ["audio/wav", "a.wav"], music: ["audio/mpeg", "a.mp3"], video: ["video/mp4", "a.mp4"], "3d": ["model/gltf-binary", "a.glb"] };
const flows = {
  state: () => state,
  setup: async (id: string) => void flowRuns.push({ setup: id }),
  run: async (id: string, edit: (flow: any, upload: (data: Uint8Array, name: string) => Promise<string>) => unknown) => {
    const nodes: Record<string, { inputs: Record<string, unknown> }> = {};
    const flow = new Proxy(nodes, { get: (_t, k: string) => (nodes[k] ??= { inputs: {} }) });
    const uploads: Array<{ name: string; bytes: number }> = [];
    await edit(flow, async (data, name) => {
      uploads.push({ name: name.replace(/^kesher-\d+-/, "kesher-<n>-"), bytes: data.length });
      return "uploaded.png";
    });
    for (const n of Object.values(nodes)) if ("seed" in n.inputs) n.inputs.seed = "<seed>";
    flowRuns.push({ flow: id, nodes: structuredClone(nodes), uploads });
    const [mimeType, filename] = made[Object.keys(made).find((k) => id.startsWith(k))!]!;
    return [{ data: Buffer.from("made-up"), mimeType, filename }];
  },
};
const deps = { flows, config: { activeModels: {}, parts: {} }, assets: { save: async (_d: unknown, mimeType: string) => ({ id: `asset-of-${mimeType}` }) } } as any;
const comfy = new Map(flowTools(deps, []).map((t) => [t.spec.name, t]));
async function comfyTool(why: string, name: string, input: Record<string, unknown>, change: Partial<typeof state> = {}): Promise<void> {
  const before = state;
  state = { ...state, ...change };
  flowRuns.length = 0;
  const t = comfy.get(name)!;
  const r = await tried(async () => {
    const out = (await t.run(input, ctx)) as any;
    return { ...out, ...(out.files ? { files: out.files.map((f: string) => f.replace(/-[0-9a-z]{6,}\.glb$/, "-<now>.glb")) } : {}), output: out.output.replace(/-[0-9a-z]{6,}\.glb/g, "-<now>.glb") };
  });
  add("comfyTool", why, { tool: name, input, ...(Object.keys(change).length ? { state: change } : {}), asks: t.askFirst?.(input) ?? null, ...r, runs: [...flowRuns] });
  state = before;
}
const lyrics = "[Verse]\nA made-up line about an example song that is long enough to sing.";
await comfyTool("a song", "make_music", { tags: "pop", lyrics, language: "he", seconds: 999, bpm: 120.4, key: "a minor", cover: false });
await comfyTool("instrumental", "make_music", { tags: "ambient instrumental", cover: false });
await comfyTool("no lyrics yet", "make_music", { tags: "pop", cover: false });
await comfyTool("a sound effect", "make_sound", { prompt: "rain on a roof", seconds: 500 });
await comfyTool("a picture in motion, tall", "animate_picture", { image: "[Attached: tall.png]", prompt: "slow zoom", seconds: 3 });
await comfyTool("a picture in motion, wide", "animate_picture", { image: "wide.png", prompt: "pan left" });
await comfyTool("a picture outside", "animate_picture", { image: "../secret.png", prompt: "x" });
await comfyTool("3D with colours", "make_3d", { image: "wide.png" });
await comfyTool("3D shape only", "make_3d", { image: "wide.png", colours: false });
await comfyTool("no such picture", "make_3d", { image: "none.png" });
await comfyTool("needs a download", "make_sound", { prompt: "x" }, { ready: false });
await comfyTool("download agreed", "make_sound", { prompt: "x", download: true }, { ready: false });
await comfyTool("downloading", "make_3d", { image: "wide.png" }, { ready: false, downloading: true });
await comfyTool("not installed", "make_3d", { image: "wide.png" }, { installed: false });
await comfyTool("not allowed", "make_3d", { image: "wide.png" }, { allowed: false });

writeGolden("media-args", cases);
await rm(root, { recursive: true, force: true });
process.exit(0);
