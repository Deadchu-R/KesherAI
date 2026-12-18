import { test } from "node:test";
import assert from "node:assert/strict";
import { ACE_MUSIC_URL, flashPreflight } from "./music-flash";

test("Flash preflight: enough, tight and short graphics memory", () => {
  assert.equal(flashPreflight(16, 100).vram, "ok");
  assert.equal(flashPreflight(8, 100).vram, "tight");
  assert.equal(flashPreflight(6, 100).vram, "short");
  assert.equal(flashPreflight(0, 100).canRun, false);
});

test("Flash preflight: disk short, tight, and unknown values do not block", () => {
  assert.equal(flashPreflight(16, 5).disk, "short");
  assert.equal(flashPreflight(16, 12).disk, "tight");
  assert.equal(flashPreflight(16, 12).canRun, true);
  assert.deepEqual(flashPreflight(undefined, undefined), { vram: "unknown", disk: "unknown", canRun: true });
});

test("the attribution link goes to acemusic.ai", () => {
  assert.equal(new URL(ACE_MUSIC_URL).hostname, "acemusic.ai");
});
