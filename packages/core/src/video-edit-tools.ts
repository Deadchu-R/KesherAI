/**
 * Chat tools for the video editor's pro features, so what the editor does on a timeline the chat can do on a file in its
 * folder (the "every page works in chat" rule): `video_speed_ramp` (a speed curve over a stretch) `video_ripple_delete` (cut ranges out, the gap closes) `video_duck_music` (music under the voice) and `video_orient` (turn and flip), `video_crop` (straighten by any angle, crop), `video_chapters` (markers as chapters) and `video_trim` (start and end). Each reads a video in
 * the chat's folder, never changes it, and writes a new .mp4 under `shared/` with the same export the editor uses
 * (video-cut.ts). No model is loaded; FFmpeg is found or fetched at the first call.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { ffInput } from "./ffmpeg-input.js";
import { parseDuration } from "./storage.js";
import { cutVideo, probeMedia, type MusicTrack, type Segment } from "./video-cut.js";
import { cleanRamp, RAMP_PRESETS, rampPieces, piecesDuration } from "./video-ramp.js";
import { keepAround, MIN_SOURCE, moveSpans, type TimeChange } from "./video-timeline.js";
import { cleanOrient } from "./video-orient.js";
import { chaptersOf, writeChapters } from "./video-chapters.js";
import { cleanCrop, insideRect, MAX_ANGLE } from "./video-crop.js";
import { cleanDuck, cleanDuckTiming, DUCK_RANGE, DUCK_TIMING } from "./video-duck.js";

/** What the tools need (tests give fakes). */
export interface VideoEditDeps {
  /** The FFmpeg program (found or downloaded on the first call). */
  ffmpeg: () => Promise<string>;
  /** The cut itself; the editor's own export by default. */
  cut?: typeof cutVideo;
  /** A video's length in seconds; read from FFmpeg's report by default. */
  duration?: (ffmpeg: string, file: string) => Promise<number>;
  /** A video's picture size in pixels; read from FFmpeg's report by default. */
  size?: (ffmpeg: string, file: string) => Promise<{ w: number; h: number }>;
  /** Writes a copy with chapters; the real stream copy by default (tests give a fake). */
  chapters?: typeof writeChapters;
}

const VIDEO_FILE = /\.(mp4|webm|mov|m4v|mkv)$/i;
const MUSIC_FILE = /\.(wav|mp3|m4a|flac|ogg)$/i;
/** One cut at a time on the computer, as the editor's export route does. */
let cutting = false;

/** A video's length in seconds from `ffmpeg -i` (0 when it cannot be read). */
export function videoSeconds(ffmpeg: string, file: string): Promise<number> {
  return new Promise((resolve) => {
    execFile(ffmpeg, ["-hide_banner", ...ffInput(file)], { timeout: 30_000, windowsHide: true }, (_e, _o, stderr) => resolve(parseDuration(String(stderr)) ?? 0));
  });
}

/** What {@link openVideo} found. */
interface Opened { file: string; ffmpeg: string; seconds: number; root: string }

/** Finds the video in the chat's folder and reads its length, or says why not. */
async function openVideo(d: VideoEditDeps, input: Record<string, unknown>, workspace: string | undefined, tool: string): Promise<Opened | string> {
  if (!workspace || typeof input.video !== "string" || !VIDEO_FILE.test(input.video)) return `${tool} needs a video file (mp4, webm, mov, m4v or mkv) in this chat's folder.`;
  const file = await resolveInWorkspace(workspace, input.video).catch(() => undefined);
  if (!file || !(await stat(file).catch(() => undefined))?.isFile()) return `Could not find ${input.video} in this chat's folder.`;
  const ffmpeg = await d.ffmpeg();
  const seconds = await (d.duration ?? videoSeconds)(ffmpeg, file);
  if (!(seconds > 0.2)) return "Could not read that video's length (is it a damaged file?).";
  return { file, ffmpeg, seconds, root: workspace };
}

/** A new name under `shared/` that no file has yet: `<name><tag>.mp4`, then ` (2)`, ` (3)`... */
async function newOutput(root: string, file: string, tag: string, wanted: unknown): Promise<string> {
  const dir = join(root, "shared");
  await mkdir(dir, { recursive: true });
  const base = (typeof wanted === "string" && wanted.trim() ? wanted : basename(file).replace(/\.[^.]+$/, "") + tag).replace(/\.mp4$/i, "").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 100) || "edited";
  let out = join(dir, `${base}.mp4`);
  for (let i = 2; existsSync(out); i++) out = join(dir, `${base} (${i}).mp4`);
  return out;
}

/** Runs a cut under the one-at-a-time guard; the new file's path as the chat sees it (relative, with `/`). */
async function runCut(d: VideoEditDeps, o: Opened, out: string, segments: Segment[], music?: MusicTrack): Promise<string> {
  if (cutting) throw new Error("Another video is being cut; try again when it is done.");
  cutting = true;
  try {
    await (d.cut ?? cutVideo)(o.ffmpeg, o.file, out, segments, undefined, undefined, undefined, music);
  } finally {
    cutting = false;
  }
  return relative(o.root, out).split(sep).join("/");
}

/** A number from the model, or undefined. */
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/**
 * The stretches of a speed ramp over `start` to `end` of a video of `seconds`: what is before and after plays as it is,
 * the middle as pieces at the curve's speeds.
 *
 * @param seconds - The video's length.
 * @param start - Where the ramp begins (0 for the whole video).
 * @param end - Where it ends (the video's end for the whole).
 * @param ramp - A preset id or keys (see video-ramp.ts).
 * @returns The stretches and the new length, or a reason it is not a ramp.
 */
export function rampPlan(seconds: number, start: number, end: number, ramp: unknown): { segments: Segment[]; length: number } | { error: string } {
  const keys = typeof ramp === "string" ? cleanRamp(RAMP_PRESETS.find((p) => p.id === ramp)?.keys) : cleanRamp(ramp);
  if (!keys.length) return { error: `Give "ramp" as one of ${RAMP_PRESETS.map((p) => p.id).join(", ")} or keys [{t: 0 to 1, v: speed 0.25 to 4}] with at least two different speeds.` };
  const a = Math.max(0, Math.min(seconds, start)), b = Math.max(a, Math.min(seconds, end));
  if (b - a < 0.3) return { error: "The ramp's stretch must be at least 0.3 s long inside the video." };
  const pieces = rampPieces(a, b, keys);
  const segments: Segment[] = [];
  if (a >= 0.1) segments.push({ from: 0, to: Math.round(a * 1000) / 1000 });
  for (const p of pieces) segments.push({ from: p.from, to: p.to, ...(p.speed !== 1 ? { speed: p.speed } : {}) });
  if (seconds - b >= 0.1) segments.push({ from: Math.round(b * 1000) / 1000, to: Math.round(seconds * 1000) / 1000 });
  return { segments, length: a + piecesDuration(pieces) + (seconds - b >= 0.1 ? seconds - b : 0) };
}

/** At most this many ranges in one call. */
const MAX_RANGES = 100;

/**
 * The stretches to keep when ranges are cut out of a video and the gaps closed (Ripple Delete).
 *
 * @param seconds - The video's length.
 * @param ranges - What the model sent (`start`, `end` in seconds).
 * @returns The stretches and the removed and new lengths, or a reason.
 */
export function rippleDeletePlan(seconds: number, ranges: unknown): { segments: Segment[]; removed: number; length: number } | { error: string } {
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > MAX_RANGES) return { error: `Give "ranges" as 1 to ${MAX_RANGES} items {start, end} in seconds.` };
  const cuts: Array<{ start: number; end: number }> = [];
  for (const r of ranges as Array<Record<string, unknown> | null>) {
    const start = num(r?.start), end = num(r?.end);
    if (start === undefined || end === undefined || start < 0 || end < 0) return { error: "Each range needs a start and an end in seconds (not negative)." };
    cuts.push({ start, end });
  }
  const keep = keepAround(seconds, cuts);
  if (!keep.length) return { error: "That would remove the whole video (or leave less than 0.1 s)." };
  const length = keep.reduce((t, k) => t + (k.to - k.from), 0);
  if (seconds - length < 0.05) return { error: "The ranges do not touch the video." };
  return { segments: keep, removed: seconds - length, length };
}

/**
 * The music track for `video_duck_music`: the numbers kept in range (a missing one is the editor's default), and ducking on.
 *
 * @param file - The music file's path.
 * @param input - What the model sent (`volume` 0 to 1.5, `depth` dB, `threshold` dB, `attack` ms, `release` ms, `start`, `fade_in`, `fade_out`).
 */
export function duckTrack(file: string, input: Record<string, unknown>): MusicTrack {
  const d = cleanDuck({ depth: input.depth, threshold: input.threshold }), t = cleanDuckTiming({ attack: input.attack, release: input.release });
  const n = (x: unknown, lo: number, hi: number, def: number): number => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : def);
  return { file, start: n(input.start, 0, 86_400, 0), volume: n(input.volume, 0, 1.5, 0.6), fadeIn: n(input.fade_in, 0, 10, 1), fadeOut: n(input.fade_out, 0, 10, 2), duck: true, duckDepth: d.depth, duckThreshold: d.threshold, duckAttack: t.attack, duckRelease: t.release };
}

/** Most spans `video_retime` takes in one call. */
export const MAX_RETIME_SPANS = 500;

/**
 * Moves timed items (subtitle lines, titles, a music start) along with cuts and inserts, the way the video editor's texts and music
 * follow a ripple delete or a ripple trim. Pure: no file is read or written.
 *
 * @param input - The model's input (untrusted): `spans` [{ start, end, text? }] in seconds, `removed` [{ start, end }] ranges cut out (in the original's time, any order), `inserted` [{ at, seconds }] time opened (original time).
 * @returns The moved spans (and the ones that fell wholly inside a cut, dropped) as text, or the problem in words.
 */
export function retimeSpans(input: Record<string, unknown>): string {
  const list = (v: unknown, what: string): Array<Record<string, unknown>> | string => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_RETIME_SPANS) return `\`${what}\` is a list of at most ${MAX_RETIME_SPANS} items.`;
    return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  };
  const spans = list(input.spans, "spans"), removed = list(input.removed, "removed"), inserted = list(input.inserted, "inserted");
  for (const x of [spans, removed, inserted]) if (typeof x === "string") return x;
  const sp = spans as Array<Record<string, unknown>>;
  if (!sp.length) return "Give `spans`: [{ start, end, text }] in seconds.";
  const n = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 86_400 ? v : undefined);
  const changes: Array<{ at: number; ch: TimeChange }> = [];
  for (const r of removed as Array<Record<string, unknown>>) {
    const a = n(r.start), b = n(r.end);
    if (a === undefined || b === undefined || b - a <= 0.001) return "Every `removed` range has a `start` and a later `end` in seconds.";
    changes.push({ at: a, ch: { kind: "gap", lo: a, hi: b } });
  }
  for (const r of inserted as Array<Record<string, unknown>>) {
    const at = n(r.at), by = n(r.seconds);
    if (at === undefined || by === undefined || by <= 0.001) return "Every `inserted` item has `at` and `seconds` (more than 0).";
    changes.push({ at, ch: { kind: "open", at, by } });
  }
  if (!changes.length) return "Give `removed` ranges and/or `inserted` stretches to move the spans along with.";
  // Latest first: the earlier cuts keep their place in the original's time.
  changes.sort((x, y) => y.at - x.at);
  let cur: Array<{ start: number; end: number; text?: string } | null> = [];
  for (const x of sp) {
    const start = n(x.start), end = n(x.end);
    if (start === undefined || end === undefined || end < start) return "Every span has a `start` and an `end` (not before the start) in seconds.";
    cur.push({ start, end, ...(typeof x.text === "string" ? { text: x.text.slice(0, 500) } : {}) });
  }
  for (const { ch } of changes) {
    const live = cur.filter((x): x is { start: number; end: number; text?: string } => !!x);
    const moved = moveSpans(live, ch);
    let k = 0;
    cur = cur.map((x) => (x ? moved[k++]! : null));
  }
  const kept = cur.filter(Boolean).length;
  const lines = cur.map((x, i) => (x ? `${i + 1}. ${x.start} - ${x.end}${x.text ? `  ${x.text}` : ""}` : `${i + 1}. dropped (it lay wholly inside a cut)`));
  return `${kept} of ${cur.length} moved:\n${lines.join("\n")}`;
}

/**
 * The video-editing chat tools.
 *
 * @param d - FFmpeg and (for tests) the cut and the length reader.
 * @returns The tools.
 */
export function videoEditTools(d: VideoEditDeps): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "video_speed_ramp",
        description: `Change the speed of a video smoothly over a stretch (a speed ramp, as CapCut's Curve speed): "slowdown" (normal to 0.25x), "speedup" (0.5x to 3x), "hero" (normal, slow in the middle, normal), "bullet" (fast, very slow in the middle, fast), or your own keys. The sound keeps its pitch. Writes a new .mp4 under shared/ and leaves the original as it is. The result is shorter or longer than the original; the answer says by how much.`,
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            ramp: { description: `A preset (${RAMP_PRESETS.map((p) => p.id).join(", ")}) or keys [{t: 0 to 1 over the stretch, v: speed 0.25 to 4, ease?: "ease" | "hold"}].` },
            start: { type: "number", description: "Where the ramped stretch starts, in seconds (default 0)." },
            end: { type: "number", description: "Where it ends (default the video's end)." },
            out: { type: "string", description: "Name of the new file (default: the name with -ramp)." },
          },
          required: ["video", "ramp"],
        },
      },
      preview: async (input) => `Ramp the speed of ${String(input.video ?? "a video")} into a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_speed_ramp");
        if (typeof o === "string") return { output: o };
        const plan = rampPlan(o.seconds, num(input.start) ?? 0, num(input.end) ?? o.seconds, input.ramp);
        if ("error" in plan) return { output: plan.error };
        const path = await runCut(d, o, await newOutput(o.root, o.file, "-ramp", input.out), plan.segments);
        return { output: `Wrote ${path}: the speed ramp is applied; the video is now ${plan.length.toFixed(1)} s (was ${o.seconds.toFixed(1)} s).` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "video_ripple_delete",
        description: "Cut one or more ranges out of a video and close the gaps (Ripple Delete: the later parts move up). For taking out a mistake, a pause or a part the user marked. Ranges are in seconds of the video, in any order; overlapping ones are joined. Writes a new .mp4 under shared/ and leaves the original as it is.",
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            ranges: { type: "array", description: "What to remove: [{start, end}] in seconds.", items: { type: "object", properties: { start: { type: "number" }, end: { type: "number" } }, required: ["start", "end"] } },
            out: { type: "string", description: "Name of the new file (default: the name with -cut)." },
          },
          required: ["video", "ranges"],
        },
      },
      preview: async (input) => `Cut ranges out of ${String(input.video ?? "a video")} into a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_ripple_delete");
        if (typeof o === "string") return { output: o };
        const plan = rippleDeletePlan(o.seconds, input.ranges);
        if ("error" in plan) return { output: plan.error };
        const path = await runCut(d, o, await newOutput(o.root, o.file, "-cut", input.out), plan.segments);
        return { output: `Wrote ${path}: removed ${plan.removed.toFixed(1)} s and closed the gaps; the video is now ${plan.length.toFixed(1)} s (was ${o.seconds.toFixed(1)} s).` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "video_duck_music",
        description: `Put a music file under a video's speech and lower the music while someone speaks (audio ducking, as Premiere's Essential Sound Ducking): the music is pressed down by \`depth\` dB (${DUCK_RANGE.depth.min}-${DUCK_RANGE.depth.max}, default ${DUCK_RANGE.depth.def}) when the voice is louder than \`threshold\` dB (${DUCK_RANGE.threshold.min} to ${DUCK_RANGE.threshold.max}, default ${DUCK_RANGE.threshold.def}), goes down in \`attack\` ms (${DUCK_TIMING.attack.min}-${DUCK_TIMING.attack.max}, default ${DUCK_TIMING.attack.def}) and comes back in \`release\` ms (${DUCK_TIMING.release.min}-${DUCK_TIMING.release.max}, default ${DUCK_TIMING.release.def}). The video needs a voice track. Writes a new .mp4 under shared/ and leaves the originals as they are.`,
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            music: { type: "string", description: "A music file (wav, mp3, m4a, flac, ogg) in this chat's folder." },
            volume: { type: "number", description: "The music's level before ducking, 0 to 1.5 (default 0.6)." },
            depth: { type: "number", description: "How far it is lowered under the voice, dB." },
            threshold: { type: "number", description: "How loud the voice must be, dB." },
            attack: { type: "number", description: "Milliseconds to go down." },
            release: { type: "number", description: "Milliseconds to come back." },
            start: { type: "number", description: "Where the music starts in the video, seconds (default 0)." },
            fade_in: { type: "number", description: "Music fade-in, seconds (default 1)." },
            fade_out: { type: "number", description: "Music fade-out at the end, seconds (default 2)." },
            out: { type: "string", description: "Name of the new file (default: the name with -music)." },
          },
          required: ["video", "music"],
        },
      },
      preview: async (input) => `Put ${String(input.music ?? "music")} under ${String(input.video ?? "a video")} with ducking, into a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_duck_music");
        if (typeof o === "string") return { output: o };
        if (typeof input.music !== "string" || !MUSIC_FILE.test(input.music)) return { output: "video_duck_music needs a music file (wav, mp3, m4a, flac or ogg) in this chat's folder." };
        const music = await resolveInWorkspace(o.root, input.music).catch(() => undefined);
        if (!music || !(await stat(music).catch(() => undefined))?.isFile()) return { output: `Could not find ${input.music} in this chat's folder.` };
        const track = duckTrack(music, input);
        const path = await runCut(d, o, await newOutput(o.root, o.file, "-music", input.out), [{ from: 0, to: Math.round(o.seconds * 1000) / 1000 }], track);
        return { output: `Wrote ${path}: the music plays under the video and goes down ${track.duckDepth} dB while someone speaks (voice over ${track.duckThreshold} dB, down in ${track.duckAttack} ms, back in ${track.duckRelease} ms).` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "video_orient",
        description: "Turn and/or flip a whole video (Premiere's Rotate and Flip, CapCut's Rotate and Mirror): `turn` 90, 180 or 270 degrees clockwise (a phone video shot on its side: 90 or 270), `flip_h` mirrors left and right, `flip_v` upside down. The flip is done first, then the turn. Turned by a quarter, the picture becomes a tall (or wide) video. Writes a new .mp4 under shared/ and leaves the original as it is.",
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            turn: { type: "number", description: "Degrees clockwise: 90, 180 or 270 (-90 also works). Default 0." },
            flip_h: { type: "boolean", description: "Mirror left and right." },
            flip_v: { type: "boolean", description: "Turn upside down (mirror top and bottom)." },
            out: { type: "string", description: "Name of the new file (default: the name with -turned)." },
          },
          required: ["video"],
        },
      },
      preview: async (input) => `Turn or flip ${String(input.video ?? "a video")} into a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_orient");
        if (typeof o === "string") return { output: o };
        const deg = num(input.turn) ?? 0;
        if (deg % 90 !== 0) return { output: "`turn` must be 90, 180 or 270 degrees (clockwise)." };
        const orient = cleanOrient({ turn: deg, flipH: input.flip_h === true, flipV: input.flip_v === true });
        if (!orient) return { output: "Nothing to do: give a `turn` of 90, 180 or 270, or `flip_h` / `flip_v`." };
        const path = await runCut(d, o, await newOutput(o.root, o.file, "-turned", input.out), [{ from: 0, to: Math.round(o.seconds * 1000) / 1000, orient }]);
        const what = [orient.flipH ? "mirrored left and right" : "", orient.flipV ? "turned upside down by a flip" : "", orient.turn ? `turned ${orient.turn * 90} degrees clockwise` : ""].filter(Boolean).join(", ");
        return { output: `Wrote ${path}: the video is ${what}.` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "video_crop",
        description: "Straighten and/or crop a whole video (Premiere's Crop effect, CapCut's Crop and Rotate, Photoshop's Straighten): `angle` turns the picture by any angle up to 45 degrees clockwise (negative = counter-clockwise; for a tilted horizon), `ratio` keeps the biggest centred part of that shape (16:9, 9:16, 1:1, 4:5, 4:3, 3:4), or `left` / `top` / `right` / `bottom` trim that many percent from each side. After a turn the crop is made as big as it can be without an empty corner (unless `fill` is false). The new video has the cropped picture's own shape. Writes a new .mp4 under shared/ and leaves the original as it is.",
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            angle: { type: "number", description: "Degrees clockwise, -45 to 45. Default 0." },
            ratio: { type: "string", description: "Keep the biggest centred part of this shape: 16:9, 9:16, 1:1, 4:5, 4:3 or 3:4." },
            left: { type: "number", description: "Percent to trim from the left edge (0 to 90)." },
            top: { type: "number", description: "Percent to trim from the top edge." },
            right: { type: "number", description: "Percent to trim from the right edge." },
            bottom: { type: "number", description: "Percent to trim from the bottom edge." },
            fill: { type: "boolean", description: "With an angle, shrink the crop so no empty corner shows (default true)." },
            out: { type: "string", description: "Name of the new file (default: the name with -cropped)." },
          },
          required: ["video"],
        },
      },
      preview: async (input) => `Straighten or crop ${String(input.video ?? "a video")} into a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_crop");
        if (typeof o === "string") return { output: o };
        const angle = num(input.angle) ?? 0;
        if (Math.abs(angle) > MAX_ANGLE) return { output: `\`angle\` is at most ${MAX_ANGLE} degrees either way (use video_orient for quarter turns).` };
        const sides = [num(input.left), num(input.top), num(input.right), num(input.bottom)].map((v) => Math.min(90, Math.max(0, v ?? 0)) / 100) as [number, number, number, number];
        const ratio = typeof input.ratio === "string" ? /^(\d{1,2}):(\d{1,2})$/.exec(input.ratio.trim()) : null;
        if (typeof input.ratio === "string" && (!ratio || !Number(ratio[1]) || !Number(ratio[2]))) return { output: "`ratio` is like 16:9, 9:16, 1:1, 4:5, 4:3 or 3:4." };
        const { w, h } = await (d.size ?? ((f, file) => probeMedia(f, file)))(o.ffmpeg, o.file);
        if (!(w > 0 && h > 0)) return { output: "Could not read that video's picture size." };
        let rect = { x: sides[0], y: sides[1], w: 1 - sides[0] - sides[2], h: 1 - sides[1] - sides[3] };
        if (ratio) rect = insideRect(angle, w, h, Number(ratio[1]) / Number(ratio[2]));
        else if (angle && input.fill !== false) rect = insideRect(angle, w, h, (rect.w * w) / Math.max(1e-6, rect.h * h));
        const crop = cleanCrop({ ...rect, angle });
        if (!crop) return { output: "Nothing to do: give an `angle`, a `ratio`, or sides to trim (`left`, `top`, `right`, `bottom`)." };
        const path = await runCut(d, o, await newOutput(o.root, o.file, "-cropped", input.out), [{ from: 0, to: Math.round(o.seconds * 1000) / 1000, crop }]);
        const what = [crop.angle ? `straightened by ${crop.angle} degrees` : "", crop.w < 1 || crop.h < 1 ? `cropped to ${Math.round(crop.w * 100)}% by ${Math.round(crop.h * 100)}% of the picture` : ""].filter(Boolean).join(" and ");
        return { output: `Wrote ${path}: the video is ${what}.` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "video_chapters",
        description: "Put named chapters into a video (Premiere's markers exported as chapters, YouTube's chapter list): each marker has a `time` in seconds and a `name`, and starts a chapter that lasts until the next marker. Players such as VLC, QuickTime and phones then show the chapter list and skip between them. A \"Start\" chapter is added when the first marker is later than a second. Copies the video without re-encoding into a new .mp4 under shared/ and leaves the original as it is.",
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            markers: {
              type: "array",
              description: "The chapters: where each starts and what it is called (at most 200).",
              items: { type: "object", properties: { time: { type: "number", description: "Seconds from the start." }, name: { type: "string", description: "The chapter's name (up to 40 characters)." } }, required: ["time"] },
            },
            out: { type: "string", description: "Name of the new file (default: the name with -chapters)." },
          },
          required: ["video", "markers"],
        },
      },
      preview: async (input) => `Put chapters into ${String(input.video ?? "a video")} as a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_chapters");
        if (typeof o === "string") return { output: o };
        const given = Array.isArray(input.markers) ? (input.markers as Array<Record<string, unknown> | null>) : [];
        const marks = given.map((m) => ({ t: m?.time, label: m?.name }));
        if (!marks.length) return { output: "Nothing to do: give `markers`, each with a `time` in seconds and a `name`." };
        const out = await newOutput(o.root, o.file, "-chapters", input.out);
        const n = await (d.chapters ?? writeChapters)(o.ffmpeg, o.file, out, marks, o.seconds);
        if (!n) return { output: `Nothing to do: no marker falls inside the video (it is ${Math.round(o.seconds * 10) / 10} s long).` };
        return { output: `Wrote ${relative(o.root, out).split(sep).join("/")}: ${n} chapter${n === 1 ? "" : "s"} (${chaptersOf(marks, o.seconds).map((c) => c.title).join(", ")}).` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "video_trim",
        description: "Trim the start and/or the end of a whole video (what dragging a clip's edge does in the video editor, Premiere's trim, CapCut's split and delete): `start` is the second where the video should now begin, `end` the second where it should now stop. Writes a new .mp4 under shared/ and leaves the original as it is.",
        inputSchema: {
          type: "object",
          properties: {
            video: { type: "string", description: "A video file in this chat's folder." },
            start: { type: "number", description: "Seconds from the start where the new video begins. Default 0." },
            end: { type: "number", description: "Seconds from the start where the new video ends. Default: the end." },
            out: { type: "string", description: "Name of the new file (default: the name with -trimmed)." },
          },
          required: ["video"],
        },
      },
      preview: async (input) => `Trim ${String(input.video ?? "a video")} into a new file.`,
      async run(input, ctx) {
        const o = await openVideo(d, input, ctx.workspace, "video_trim");
        if (typeof o === "string") return { output: o };
        const from = num(input.start) ?? 0, to = Math.min(o.seconds, num(input.end) ?? o.seconds);
        if (from < 0) return { output: "`start` cannot be before the beginning of the video." };
        if (from < 0.001 && o.seconds - to < 0.001) return { output: "Nothing to do: give a `start` after the beginning and/or an `end` before the end." };
        if (to - from < MIN_SOURCE) return { output: `Nothing would be left: the video is ${Math.round(o.seconds * 10) / 10} s long and the part kept must be at least ${MIN_SOURCE} s.` };
        const path = await runCut(d, o, await newOutput(o.root, o.file, "-trimmed", input.out), [{ from: Math.round(from * 1000) / 1000, to: Math.round(to * 1000) / 1000 }]);
        return { output: `Wrote ${path}: the video now runs from ${Math.round(from * 100) / 100} s to ${Math.round(to * 100) / 100} s of the original (${Math.round((to - from) * 100) / 100} s long).` };
      },
    },
    {
      risk: "safe",
      spec: {
        name: "video_retime",
        description: "Move timed items (subtitle lines, titles, a music start) along with cuts made in a video, the way the video editor's texts and music follow a ripple delete or a ripple trim: give the items as `spans` (seconds), the `removed` ranges (original time) and/or `inserted` stretches. Items wholly inside a cut are dropped. Changes no file; returns the new times.",
        inputSchema: {
          type: "object",
          properties: {
            spans: { type: "array", description: "The items: [{start, end, text?}] in seconds.", items: { type: "object", properties: { start: { type: "number" }, end: { type: "number" }, text: { type: "string" } }, required: ["start", "end"] } },
            removed: { type: "array", description: "Ranges that were cut out: [{start, end}] in the original's seconds.", items: { type: "object", properties: { start: { type: "number" }, end: { type: "number" } }, required: ["start", "end"] } },
            inserted: { type: "array", description: "Time that was opened: [{at, seconds}] in the original's seconds.", items: { type: "object", properties: { at: { type: "number" }, seconds: { type: "number" } }, required: ["at", "seconds"] } },
          },
          required: ["spans"],
        },
      },
      async run(input) {
        return { output: retimeSpans(input) };
      },
    },
  ];
}

