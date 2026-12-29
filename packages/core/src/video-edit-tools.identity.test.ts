import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { duckTrack, rampPlan, retimeSpans, rippleDeletePlan, videoEditTools, type VideoEditDeps } from "./video-edit-tools.js";
import { chaptersOf } from "./video-chapters.js";
import { parseDuration } from "./storage.js";
import { ffInput } from "./ffmpeg-input.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/**
 * The cases of crates/kesher-core/tests/video_edit_tools.rs: the tools' specs, plans and answers for made-up requests,
 * with a fake export, length reader and picture size, over empty made-up files. The chat's folder is written as ROOT.
 */

let seed = 23;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
const nums = [-5, -0.5, 0, 0.0005, 0.05, 0.1, 0.3, 0.5, 1, 2.25, 3, 4.75, 5, 9.95, 10, 12, 30, 45, 45.1, 90, 100, 270, 360, -90, 86_400, "3", null, true];
const ramps = ["slowdown", "speedup", "hero", "bullet", "other", [], [{ t: 0, v: 1 }, { t: 1, v: 2 }], [{ t: 0, v: 1 }, { t: 0.5, v: 4, ease: "hold" }, { t: 1, v: 0.25 }], [{ t: 0, v: 2 }], 7, null];
const FILES = ["clip.mp4", "Trip.MOV", "סרט שלי.mkv", "a&b'c.webm", "noext", "song.mp3", "Beat.WAV", "shared/clip-cut.mp4", "shared/clip-cut (2).mp4", "shared/edited.mp4"];

const some = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).filter(() => next(3) > 0));
const range = () => (next(20) === 0 ? pick([null, 3, "x", {}]) : next(4) === 0 ? { start: pick(nums), end: pick(nums) } : { start: pick([0, 0.05, 1, 2.25, 4.75]), end: pick([0.1, 1.5, 3, 5, 9.95, 30]) });

/** A request to one tool, mostly sensible. */
function request(tool: string): Record<string, unknown> {
  const video = next(4) ? "clip.mp4" : pick(["Trip.MOV", "סרט שלי.mkv", "a&b'c.webm", "noext", "missing.mp4", "song.mp3", 5, null]);
  const out = next(2) ? {} : { out: pick(["", "  ", "my cut", "x.MP4", "../../up", "שם: חדש?", "😀 face", "y".repeat(120), "edited", 4]) };
  const extra: Record<string, () => Record<string, unknown>> = {
    video_speed_ramp: () => some({ ramp: pick(ramps), start: pick(nums), end: pick(nums) }),
    video_ripple_delete: () => some({ ranges: next(8) === 0 ? pick([[], "x", null, Array.from({ length: 101 }, () => ({ start: 1, end: 2 }))]) : Array.from({ length: 1 + next(3) }, range) }),
    video_duck_music: () => some({ music: pick(["song.mp3", "Beat.WAV", "none.mp3", "clip.mp4", 3]), volume: pick(nums), depth: pick(nums), threshold: pick([...nums, -20, -60]), attack: pick(nums), release: pick([...nums, 700]), start: pick(nums), fade_in: pick(nums), fade_out: pick(nums) }),
    video_orient: () => some({ turn: pick(nums), flip_h: pick([true, false, 1]), flip_v: pick([true, false, "true"]) }),
    video_crop: () => some({ angle: pick(nums), ratio: pick(["16:9", " 1:1 ", "4:5", "0:3", "3:0", "a:b", "100:1", "16/9", 2]), left: pick(nums), top: pick(nums), right: pick(nums), bottom: pick(nums), fill: pick([true, false, 0]) }),
    video_chapters: () => some({ markers: next(6) === 0 ? pick([[], "x", null, [null, 3]]) : Array.from({ length: next(4) }, () => some({ time: pick(nums), name: pick(["intro", "", "שלום", 4]) })) }),
    video_trim: () => some({ start: pick(nums), end: pick(nums) }),
  };
  return { ...(next(12) ? { video } : {}), ...extra[tool]!(), ...out };
}

const TOOLS = ["video_speed_ramp", "video_ripple_delete", "video_duck_music", "video_orient", "video_crop", "video_chapters", "video_trim"];

function retimeInput(): Record<string, unknown> {
  const spans = () => Array.from({ length: next(4) }, () => (next(10) === 0 ? pick([null, 3, [1]]) : some({ start: pick([0, 1, 2, 5, 9]), end: pick([1, 3, 6, 10, 20, -1]), text: pick(["a", "", "כתוביות", "z".repeat(600), 2]) })));
  const removed = () => Array.from({ length: next(3) }, () => some({ start: pick([0, 1, 4, 8]), end: pick([1, 2, 5, 12, 86_400]) }));
  const inserted = () => Array.from({ length: next(2) }, () => some({ at: pick([0, 2, 7, -1]), seconds: pick([0, 0.5, 3]) }));
  return some<unknown>({ spans: next(9) === 0 ? pick(["x", null]) : spans(), removed: next(9) === 0 ? pick([{}, null]) : removed(), inserted: inserted() });
}

type Case = { fn: string; in: unknown; out: unknown };

async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out === undefined ? null : out });
  // The long name: Windows gives the temporary folder by its short one (RUNNER~1), and the tools answer with the long one.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "kesher-video-edit-")));
  for (const f of FILES) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  const shown = <T>(v: T): T => JSON.parse(JSON.stringify(v).split(JSON.stringify(root).slice(1, -1)).join("ROOT").replaceAll("\\\\", "/")) as T;
  let world = { seconds: 10, w: 1920, h: 1080, chapters: -1, fails: false };
  let log: unknown[] = [];
  const deps: VideoEditDeps = {
    ffmpeg: async () => "ffmpeg",
    duration: async () => world.seconds,
    size: async () => ({ w: world.w, h: world.h }),
    cut: (async (_f: string, input: string, out: string, segments: unknown, _a: unknown, _b: unknown, _c: unknown, music: unknown) => {
      if (world.fails) throw new Error("FFmpeg said no");
      log.push(shown({ cut: input, out, segments, ...(music ? { music } : {}) }));
    }) as never,
    chapters: (async (_f: string, input: string, out: string, markers: unknown, total: number) => {
      const n = world.chapters < 0 ? chaptersOf(markers, total).length : world.chapters;
      log.push(shown({ chapters: input, out, markers, total }));
      return n;
    }) as never,
  };
  const tools = videoEditTools(deps);
  const tool = (name: string) => tools.find((t) => t.spec.name === name)!;
  try {
    add("specs", null, tools.map((t) => ({ risk: t.risk, spec: t.spec })));
    for (let i = 0; i < 420; i++) {
      const name = TOOLS[i % TOOLS.length]!;
      const input = JSON.parse(JSON.stringify(request(name))) as Record<string, unknown>;
      world = { seconds: pick([10, 10, 10, 3.25, 0.2, 0.25, 61.05, 0]), w: pick([1920, 1080, 640, 0]), h: pick([1080, 1920, 480]), chapters: pick([-1, -1, 0, 1]), fails: next(15) === 0 };
      const workspace = next(20) === 0 ? "" : "ROOT";
      log = [];
      const preview = await tool(name).preview!(input, {} as never);
      const answer = await tool(name).run(input, { workspace: workspace ? root : undefined } as never).then((r) => ({ output: (r as { output: string }).output }), (e: Error) => ({ error: e.message }));
      add("run", { tool: name, input, workspace, ...world }, shown({ preview, ...answer, log }));
    }
    for (let i = 0; i < 200; i++) {
      const input = JSON.parse(JSON.stringify(retimeInput())) as Record<string, unknown>;
      add("retime", { input }, retimeSpans(input));
    }
    add("retime", { input: { spans: Array.from({ length: 501 }, () => 1) } }, retimeSpans({ spans: Array.from({ length: 501 }, () => 1) }));
    for (let i = 0; i < 80; i++) {
      const seconds = pick([0.3, 1, 10, 33.3333]), start = pick([-1, 0, 0.05, 0.1, 2, 9.9, 12]), end = pick([0, 0.4, 5, 9.95, 10, 40]), ramp = pick(ramps);
      add("rampPlan", { seconds, start, end, ramp }, rampPlan(seconds, start, end, ramp));
      const ranges = Array.from({ length: next(4) }, range);
      add("rippleDeletePlan", { seconds, ranges }, rippleDeletePlan(seconds, ranges));
      const input = JSON.parse(JSON.stringify(some({ volume: pick(nums), depth: pick(nums), threshold: pick(nums), attack: pick(nums), release: pick(nums), start: pick(nums), fade_in: pick(nums), fade_out: pick(nums) }))) as Record<string, unknown>;
      add("duckTrack", { input }, duckTrack("m.mp3", input));
    }
    for (const text of ["", "Duration: 00:00:10.00, start", "x Duration: 01:02:03.5", "Duration: N/A", "Duration: N/A\nDuration: 00:01:00.00"]) add("duration", { text }, parseDuration(text) ?? 0);
    add("reportArgs", { file: "in.mp4" }, ["-hide_banner", ...ffInput("in.mp4")]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return cases;
}

test("the video edit tools golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("video_edit_tools", cases);
  assert.deepEqual(readGolden("video_edit_tools").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
