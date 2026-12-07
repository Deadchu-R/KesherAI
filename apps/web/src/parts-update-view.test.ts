import assert from "node:assert/strict";
import { test } from "node:test";
import { mb, partsBusy, partsLine, partsPercent, partsWords, type PartsView } from "./parts-update-view";

const he = (h: string) => h;
const en = (_h: string, e: string) => e;

test("parts view: sizes, words and percent", () => {
  assert.equal(mb(0), "0.1 MB");
  assert.equal(mb(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(partsWords(["core", "ui"], en), "the server and the interface");
  assert.equal(partsWords(["ui"], he), "הממשק");
  assert.equal(partsPercent({ available: true, phase: "downloading", received: 50, total: 200 }), 25);
  assert.equal(partsPercent({ available: true, phase: "ready" }), undefined);
  assert.equal(partsBusy({ available: true, phase: "restarting" }), true);
  assert.equal(partsBusy({ available: true, phase: "ready" }), false);
});

test("parts view: the line for each step, in Hebrew and English", () => {
  const ready: PartsView = { available: true, phase: "ready", offer: { version: "0.7.1", action: "parts", changed: [{ name: "ui", size: 3 * 1048576 }], bytes: 3 * 1048576 } };
  assert.equal(partsLine(ready, en), "Version 0.7.1: only the interface changed (3.0 MB)");
  assert.match(partsLine(ready, he), /רק הממשק השתנה/);
  assert.match(partsLine({ available: true, phase: "idle", offer: { version: "0.8.0", action: "installer", changed: [], bytes: 0, why: "shell" } }, en), /full installer is needed \(this version needs a newer app\)/);
  assert.match(partsLine({ available: true, phase: "failed", fallback: true, error: "x" }, he), /הגרסה הקודמת נשארה/);
  assert.match(partsLine({ available: true, phase: "done", last: { version: "0.7.1", parts: ["core"], bytes: 1048576, at: "", ok: true } }, en), /Updated to 0.7.1: only the server/);
  assert.equal(partsLine({ available: true, phase: "idle" }, en), "");
});
