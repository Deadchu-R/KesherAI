import { test } from "node:test";
import assert from "node:assert/strict";
import { planInBetween, wanLength } from "./wan-frames.js";

test("wanLength: always 4n+1, at least 5", () => {
  assert.equal(wanLength(0), 5);
  assert.equal(wanLength(120), 121);
  assert.equal(wanLength(122), 121);
  assert.equal(wanLength(124), 125);
  for (let f = 0; f < 200; f++) assert.equal((wanLength(f) - 1) % 4, 0);
});

test("planInBetween: both shared frames are trimmed by 1/FPS, so nothing repeats at the joins", () => {
  const p = planInBetween(2);
  assert.equal((p.length - 1) % 4, 0);
  assert.equal(p.trimStart, 1 / 24);
  assert.equal(p.trimEnd, 1 / 24);
  assert.equal(p.keptFrames, p.length - 2);
  assert.ok(Math.abs(p.keptFrames - 48) <= 2);
});
