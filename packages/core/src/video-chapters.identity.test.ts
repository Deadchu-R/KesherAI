import { test } from "node:test";
import assert from "node:assert/strict";
import { chapterArgs, chapterMeta, chaptersOf, START_NAME, writeChapters } from "./video-chapters.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** The cases of crates/kesher-core/tests/video_chapters.rs: what the TypeScript makes of made-up markers. */

let seed = 17;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
const times = [-1, 0, 0.0005, 0.05, 0.5, 1, 1.0004, 1.001, 2, 4.95, 5, 9.9, 9.95, 10, 30.1234, 3600];
const labels = ["", "intro", "שלום\nעולם", "a=b;c#d\\e", "line\r\nbreak", "x".repeat(50), "  spaced  out ", 5, undefined];
const junk = [null, true, 0, "x", {}, []];

type Case = { fn: string; in: unknown; out: unknown };

async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
  add("startName", null, START_NAME);
  for (const markers of junk) add("chaptersOf", { markers, total: 10 }, chaptersOf(markers, 10));
  for (let i = 0; i < 150; i++) {
    const markers = Array.from({ length: next(6) }, () => ({ t: pick(times), label: pick(labels) }));
    const total = pick([-5, 0, 0.05, 0.1, 0.2, 1, 5, 10, 10.0004, 3601, 7200.5]);
    const chapters = chaptersOf(markers, total);
    add("chaptersOf", { markers, total }, chapters);
    add("chapterMeta", { markers, total }, chapterMeta(chapters));
  }
  // Titles the markers' cleaning would not keep, straight into the escaping.
  for (const title of ["a\nb", "a\r\nb", "\r", "=;#\\", "", "כותרת"]) add("escape", { title }, chapterMeta([{ start: 0, end: 1500, title }]));
  add("chapterArgs", { input: "in.mp4", meta: "m.txt", output: "out dir/o.mp4" }, chapterArgs("in.mp4", "m.txt", "out dir/o.mp4"));
  // No usable markers: nothing is written or run.
  add("writeNothing", null, await writeChapters("no-such-ffmpeg", "in.mp4", "out.mp4", [], 10));
  return cases;
}

test("the video chapters golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("video_chapters", cases);
  assert.deepEqual(readGolden("video_chapters").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
