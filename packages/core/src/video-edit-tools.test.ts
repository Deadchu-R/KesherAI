import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rampPlan, rippleDeletePlan, videoEditTools } from "./video-edit-tools.js";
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
