import assert from "node:assert/strict";
import { test } from "node:test";
import { geminiTitleTrigger, TITLE_WINDOW_MS } from "./gemini-title.js";
import { cleanSettings } from "./gemini-reader.js";

function setup(on: boolean) {
  let reads = 0;
  let t = 1_000_000;
  const go = geminiTitleTrigger({ enabled: () => on, run: async () => void reads++, now: () => t });
  return { go, reads: () => reads, tick: (ms: number) => void (t += ms) };
}

test("a Gemini title starts the reader once, two close together start one", async () => {
  const s = setup(true);
  assert.equal(await s.go("Your research is ready"), true);
  assert.equal(await s.go("Your research is ready"), false);
  assert.equal(s.reads(), 1);
  s.tick(TITLE_WINDOW_MS + 1);
  assert.equal(await s.go("Another"), true);
  assert.equal(s.reads(), 2);
});

test("an empty title starts nothing; with the setting off nothing starts", async () => {
  const s = setup(true);
  assert.equal(await s.go("  "), false);
  const off = setup(false);
  assert.equal(await off.go("Your research is ready"), false);
  assert.equal(off.reads() + s.reads(), 0);
});

test("the setting is off until turned on", () => {
  assert.equal(cleanSettings({}).phoneTitle, false);
  assert.equal(cleanSettings({ phoneTitle: true }).phoneTitle, true);
});
