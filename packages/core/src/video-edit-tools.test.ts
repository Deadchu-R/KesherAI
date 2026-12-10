import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duckTrack, rampPlan, rippleDeletePlan, videoEditTools } from "./video-edit-tools.js";
import { cutArgs, type Segment } from "./video-cut.js";

const text = (r: unknown): string => String((r as { output: string }).output);

test("rampPlan: the video before and after the ramp is kept, the middle is pieces; the length follows", () => {
  const p = rampPlan(20, 5, 15, "slowdown");
  assert.ok(!("error" in p));
  const { segments, length } = p as { segments: Segment[]; length: number };
  assert.deepEqual(segments[0], { from: 0, to: 5 });
  assert.deepEqual(segments.at(-1), { from: 15, to: 20 });
  assert.ok(segments.length > 4);
  // contiguous in the source
  segments.forEach((s, i) => { if (i) assert.equal(s.from, segments[i - 1]!.to); });
  const played = segments.reduce((t, s) => t + (s.to - s.from) / (s.speed ?? 1), 0);
  assert.ok(Math.abs(played - length) < 1e-6);
  assert.ok(length > 20);
});

test("rampPlan: whole video by default, junk and too short stretches give a reason", () => {
  const whole = rampPlan(8, 0, 8, "hero") as { segments: Segment[] };
  assert.equal(whole.segments[0]!.from, 0);
  assert.equal(whole.segments.at(-1)!.to, 8);
  assert.match((rampPlan(8, 0, 8, "nope") as { error: string }).error, /slowdown/);
  assert.match((rampPlan(8, 0, 8, [{ t: 0, v: 1 }, { t: 1, v: 1 }]) as { error: string }).error, /different speeds/);
  assert.match((rampPlan(8, 3, 3.1, "hero") as { error: string }).error, /0.3 s/);
});

test("a ramp's stretches make an export command with a speed on each piece", () => {
  const { segments } = rampPlan(10, 0, 10, "slowdown") as { segments: Segment[] };
  const args = cutArgs("in.mp4", "out.mp4", segments, true).join(" ");
  assert.match(args, /atempo/);
  assert.match(args, /setpts/);
});

test("video_speed_ramp writes a new file in shared/ and never the original", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-vramp-"));
  try {
    await writeFile(join(ws, "clip.mp4"), "not really a video");
    let seen: { out: string; segments: Segment[] } | undefined;
    const [tool] = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 12, cut: async (_f, _i, out, segments) => { seen = { out, segments: [...segments] }; await writeFile(out, "x"); } });
    const ctx = { workspace: ws } as never;
    const r = text(await tool!.run({ video: "clip.mp4", ramp: "hero", start: 2, end: 10 }, ctx));
    assert.match(r, /Wrote shared\/clip-ramp\.mp4/);
    assert.ok(seen && seen.out.endsWith("clip-ramp.mp4") && seen.segments.length > 3);
    // a second run does not overwrite the first
    assert.match(text(await tool!.run({ video: "clip.mp4", ramp: "hero" }, ctx)), /clip-ramp \(2\)\.mp4/);
    assert.match(text(await tool!.run({ video: "../x.mp4", ramp: "hero" }, ctx)), /Could not find/);
    assert.match(text(await tool!.run({ video: "clip.txt", ramp: "hero" }, ctx)), /needs a video/);
    assert.match(text(await tool!.run({ video: "clip.mp4", ramp: "zzz" }, ctx)), /Give "ramp"/);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("rippleDeletePlan: the gaps between the ranges are kept; bad input gets a reason", () => {
  const p = rippleDeletePlan(20, [{ start: 5, end: 8 }, { start: 12, end: 15 }]) as { segments: Segment[]; removed: number; length: number };
  assert.deepEqual(p.segments, [{ from: 0, to: 5 }, { from: 8, to: 12 }, { from: 15, to: 20 }]);
  assert.equal(p.removed, 6);
  assert.equal(p.length, 14);
  assert.match((rippleDeletePlan(20, []) as { error: string }).error, /ranges/);
  assert.match((rippleDeletePlan(20, [{ start: "a", end: 2 }]) as { error: string }).error, /start and an end/);
  assert.match((rippleDeletePlan(20, [{ start: -1, end: 2 }]) as { error: string }).error, /not negative/);
  assert.match((rippleDeletePlan(20, [{ start: 0, end: 25 }]) as { error: string }).error, /whole video/);
  assert.match((rippleDeletePlan(20, [{ start: 30, end: 40 }]) as { error: string }).error, /do not touch/);
});

test("video_ripple_delete writes -cut.mp4 with the kept stretches", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-vcut-"));
  try {
    await writeFile(join(ws, "a.mp4"), "x");
    let seen: Segment[] = [];
    const tools = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 30, cut: async (_f, _i, out, segments) => { seen = [...segments]; await writeFile(out, "x"); } });
    const tool = tools.find((t) => t.spec.name === "video_ripple_delete")!;
    const r = text(await tool.run({ video: "a.mp4", ranges: [{ start: 10, end: 14 }, { start: 2, end: 3 }] }, { workspace: ws } as never));
    assert.match(r, /Wrote shared\/a-cut\.mp4: removed 5\.0 s/);
    assert.deepEqual(seen, [{ from: 0, to: 2 }, { from: 3, to: 10 }, { from: 14, to: 30 }]);
    assert.match(text(await tool.run({ video: "a.mp4", ranges: "no" }, { workspace: ws } as never)), /Give "ranges"/);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("duckTrack keeps every number in range and turns ducking on", () => {
  assert.deepEqual(duckTrack("m.mp3", {}), { file: "m.mp3", start: 0, volume: 0.6, fadeIn: 1, fadeOut: 2, duck: true, duckDepth: 10, duckThreshold: -30, duckAttack: 20, duckRelease: 400 });
  const t = duckTrack("m.mp3", { volume: 9, depth: 99, threshold: -99, attack: 1, release: 99999, start: -4, fade_in: "x" });
  assert.deepEqual([t.volume, t.duckDepth, t.duckThreshold, t.duckAttack, t.duckRelease, t.start, t.fadeIn], [1.5, 30, -50, 5, 2000, 0, 1]);
});

test("video_duck_music hands the music track to the export", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-vduck-"));
  try {
    await writeFile(join(ws, "talk.mp4"), "x");
    await writeFile(join(ws, "bed.mp3"), "x");
    let seen: { music?: { file: string; duckAttack?: number }; segments: Segment[] } | undefined;
    const tools = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 40, cut: async (_f, _i, out, segments, _s, _b, _sh, music) => { seen = { segments: [...segments], ...(music ? { music } : {}) }; await writeFile(out, "x"); } });
    const tool = tools.find((t) => t.spec.name === "video_duck_music")!;
    const ctx = { workspace: ws } as never;
    const r = text(await tool.run({ video: "talk.mp4", music: "bed.mp3", depth: 18, attack: 60 }, ctx));
    assert.match(r, /Wrote shared\/talk-music\.mp4/);
    assert.match(r, /18 dB/);
    assert.deepEqual(seen!.segments, [{ from: 0, to: 40 }]);
    assert.equal(seen!.music!.duckAttack, 60);
    assert.ok(seen!.music!.file.endsWith("bed.mp3"));
    assert.match(text(await tool.run({ video: "talk.mp4", music: "bed.txt" }, ctx)), /needs a music file/);
    assert.match(text(await tool.run({ video: "talk.mp4", music: "nope.mp3" }, ctx)), /Could not find/);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("video_trim keeps the part between start and end in a new file; nothing to do and nothing left are said in words", async () => {
  const seen: Array<{ segments: unknown }> = [];
  const tools = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 12, cut: (async (_f: string, _i: string, _o: string, segments: unknown) => { seen.push({ segments }); }) as never });
  const tool = tools.find((t) => t.spec.name === "video_trim")!;
  assert.ok(tool);
  const ws = await mkdtemp(join(tmpdir(), "kesher-trim-"));
  try {
    await writeFile(join(ws, "clip.mp4"), "x");
    const text = (r: unknown) => String((r as { output: string }).output);
    assert.match(text(await tool.run({ video: "clip.mp4" }, { workspace: ws } as never)), /Nothing to do/);
    assert.match(text(await tool.run({ video: "clip.mp4", start: -1 }, { workspace: ws } as never)), /cannot be before/);
    assert.match(text(await tool.run({ video: "clip.mp4", start: 11.95 }, { workspace: ws } as never)), /Nothing would be left/);
    assert.match(text(await tool.run({ video: "clip.mp4", start: 2, end: 9.5 }, { workspace: ws } as never)), /Wrote shared\/clip-trimmed\.mp4: the video now runs from 2 s to 9\.5 s of the original \(7\.5 s long\)/);
    assert.deepEqual(seen[0]!.segments, [{ from: 2, to: 9.5 }]);
    await tool.run({ video: "clip.mp4", end: 99 }, { workspace: ws } as never).then((r) => assert.match(text(r), /Nothing to do/));
    await tool.run({ video: "clip.mp4", end: 5 }, { workspace: ws } as never);
    assert.deepEqual(seen[1]!.segments, [{ from: 0, to: 5 }]);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("video_retime moves subtitle lines along with cuts and inserts, and says what is wrong", async () => {
  const { retimeSpans } = await import("./video-edit-tools.js");
  const spans = [{ start: 1, end: 3, text: "a" }, { start: 8, end: 12, text: "b" }, { start: 10.5, end: 11.5, text: "gone" }, { start: 20, end: 25, text: "c" }];
  // Two cuts given in any order: 10-14 (4 s) and 4-6 (2 s); later items move by both.
  const out = retimeSpans({ spans, removed: [{ start: 4, end: 6 }, { start: 10, end: 14 }] });
  assert.match(out, /3 of 4 moved/);
  assert.match(out, /1\. 1 - 3\s+a/);
  assert.match(out, /2\. 6 - 8\s+b/, "8-12 loses the first cut before it (2 s) and its tail to the second (2 s)");
  assert.match(out, /3\. dropped/);
  assert.match(out, /4\. 14 - 19\s+c/, "20-25 moves up by 6 s");
  assert.match(retimeSpans({ spans: [{ start: 5, end: 6 }], inserted: [{ at: 2, seconds: 3 }] }), /1\. 8 - 9/);
  assert.match(retimeSpans({ spans: [] }), /Give `spans`/);
  assert.match(retimeSpans({ spans: [{ start: 1, end: 2 }] }), /Give `removed`/);
  assert.match(retimeSpans({ spans: [{ start: 1, end: 2 }], removed: [{ start: 5, end: 4 }] }), /later `end`/);
  assert.match(retimeSpans({ spans: [{ start: "x", end: 2 }], removed: [{ start: 1, end: 4 }] }), /Every span/);
  assert.match(retimeSpans({ spans: "no" }), /list of at most/);
  const tool = videoEditTools({}).find((t) => t.spec.name === "video_retime")!;
  assert.equal(tool.risk, "safe");
  assert.match(String((await tool.run({ spans: [{ start: 9, end: 10 }], removed: [{ start: 0, end: 2 }] }, {} as never) as { output: string }).output), /1\. 7 - 8/);
});
