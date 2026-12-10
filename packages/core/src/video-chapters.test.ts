import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addChapters, chapterArgs, chapterMeta, chaptersOf } from "./video-chapters.js";
import { videoEditTools } from "./video-edit-tools.js";

test("chaptersOf: one per marker until the next, a Start chapter first when the first marker is late, names filled in", () => {
  assert.deepEqual(chaptersOf([{ t: 10, label: "Intro" }, { t: 4, label: "" }, { t: 30, label: "End" }], 40), [
    { start: 0, end: 4000, title: "Start" },
    { start: 4000, end: 10000, title: "Chapter 2" },
    { start: 10000, end: 30000, title: "Intro" },
    { start: 30000, end: 40000, title: "End" },
  ]);
  assert.deepEqual(chaptersOf([{ t: 0.4, label: "Hello" }], 5), [{ start: 0, end: 5000, title: "Hello" }], "a marker at the very start is the first chapter");
  assert.deepEqual(chaptersOf([{ t: 50, label: "late" }], 40), [], "after the end: nothing");
  assert.deepEqual(chaptersOf([], 40), []);
  assert.deepEqual(chaptersOf("x", 40), []);
  assert.deepEqual(chaptersOf([{ t: 1, label: "a" }], 0), []);
});

test("chapterMeta escapes what FFmpeg's metadata file reads specially; args copy the streams and map the chapters", () => {
  const text = chapterMeta([{ start: 0, end: 1500, title: "a=b; #c \\ d" }, { start: 1500, end: 3000, title: "שלום" }]);
  assert.equal(text, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1500\ntitle=a\\=b\\; \\#c \\\\ d\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1500\nEND=3000\ntitle=שלום\n");
  const a = chapterArgs("in.mp4", "m.txt", "out.mp4").join(" ");
  assert.match(a, /-i in\.mp4 -i m\.txt -map 0 -map_metadata 0 -map_chapters 1 -c copy .* out\.mp4$/);
});

test("video_chapters copies a video with named chapters into a new file and says what it did; junk is refused in words", async () => {
  const seen: Array<{ input: string; output: string; markers: unknown; total: number }> = [];
  const tools = videoEditTools({ ffmpeg: async () => "ffmpeg", duration: async () => 40, chapters: (async (_f: string, input: string, output: string, markers: unknown, total: number) => { seen.push({ input, output, markers, total }); return 3; }) as never });
  const tool = tools.find((t) => t.spec.name === "video_chapters")!;
  assert.ok(tool);
  const ws = await mkdtemp(join(tmpdir(), "kesher-chap-"));
  try {
    await writeFile(join(ws, "clip.mp4"), "x");
    const text = (r: unknown) => String((r as { output: string }).output);
    assert.match(text(await tool.run({ video: "clip.mp4" }, { workspace: ws } as never)), /Nothing to do/);
    assert.match(text(await tool.run({ video: "clip.mp4", markers: [] }, { workspace: ws } as never)), /Nothing to do/);
    const r = await tool.run({ video: "clip.mp4", markers: [{ time: 5, name: "Intro" }, { time: 20 }, null, { time: "x" }] }, { workspace: ws } as never);
    assert.match(text(r), /Wrote shared\/clip-chapters\.mp4: 3 chapters \(Start, Intro, Chapter 3\)/);
    assert.equal(seen[0]!.total, 40);
    assert.ok(seen[0]!.output.endsWith("clip-chapters.mp4"));
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("a real FFmpeg run: the chapters are in the file with their names and times, and no helper file is left", { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-chap-"));
  try {
    const file = join(dir, "in.mp4");
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=10:duration=6", file]);
    const before = (await stat(file)).size;
    assert.equal(await addChapters("ffmpeg", file, [{ t: 2, label: "Middle" }, { t: 4, label: "Ending: the=end" }], 6), 3);
    assert.ok((await stat(file)).size > before / 2);
    const report = (() => { try { execFileSync("ffmpeg", ["-i", file], { stdio: "pipe" }); return ""; } catch (e) { return String((e as { stderr?: Buffer }).stderr); } })();
    assert.match(report, /Chapter #0:0: start 0\.0+, end 2\.0+/);
    assert.match(report, /title\s*: Start/);
    assert.match(report, /Chapter #0:1: start 2\.0+, end 4\.0+/);
    assert.match(report, /title\s*: Middle/);
    assert.match(report, /title\s*: Ending: the=end/);
    assert.deepEqual((await readdir(dir)).sort(), ["in.mp4"]);
    assert.equal(await addChapters("ffmpeg", file, [], 6), 0, "no markers: the file is left alone");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function hasFfmpeg(): boolean {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; }
}
