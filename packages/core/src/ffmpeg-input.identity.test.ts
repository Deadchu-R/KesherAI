import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { FF_PROTOCOLS, ffInput } from "./ffmpeg-input.js";

const INPUTS: [string, string[]][] = [
  ["/in/a.mp4", []],
  ["pipe:0", []],
  ["/in/b.mp3", ["-ss", "12.5"]],
  ["/in/loop.png", ["-loop", "1", "-framerate", "25"]],
  ["/in/סרט.mp4", ["-hwaccel", "vaapi"]],
  ["", []],
  ["http://example.invalid/list.m3u8", ["-re"]],
];

function cases(): unknown[] {
  return [
    { fn: "FF_PROTOCOLS", out: FF_PROTOCOLS },
    ...INPUTS.map(([file, before]) => ({ fn: "ffInput", file, before, out: ffInput(file, before) })),
    { fn: "ffInput", file: "/in/default.mp4", before: null, out: ffInput("/in/default.mp4") },
  ];
}

test("ffmpeg_input golden fixture matches the TypeScript", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("ffmpeg_input", made);
  assert.deepEqual((readGolden("ffmpeg_input") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
