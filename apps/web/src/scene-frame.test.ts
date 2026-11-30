import { test } from "node:test";
import assert from "node:assert/strict";
import { onFrameSend, setFramePair, setPendingFrame, takeFrameLine } from "./scene-frame";

test("S4 send path: one frame after the step by default, before + after only when the switch is on", async () => {
  // What each send really handed the model (S4's per-step log).
  const seen: number[] = [];
  const off = onFrameSend((s) => { if (s.conv === "c1") seen.push(s.images); });
  // The uploads takeFrameLine makes, counted through a fetch stub (no server in the test).
  const real = globalThis.fetch;
  const uploads: string[] = [];
  globalThis.fetch = (async (_url: string, init?: { body?: unknown }) => {
    uploads.push(init?.body instanceof Blob ? `${init.body.size}` : "0");
    return { ok: true, json: async () => ({ path: `/files/${uploads.length}.jpg` }) };
  }) as typeof globalThis.fetch;
  const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
  try {
    // Default: the newest frame after the step, never a before-frame.
    setFramePair("c1", false);
    setPendingFrame("c1", jpeg);
    const line = await takeFrameLine("c1");
    assert.equal(uploads.length, 1);
    assert.equal(seen.at(-1), 1);
    assert.match(line, /files\/1\.jpg/);

    // Switch on, but the first step has no before-frame kept yet: still one.
    setFramePair("c1", true);
    setPendingFrame("c1", jpeg);
    await takeFrameLine("c1");
    assert.equal(uploads.length, 2);
    assert.equal(seen.at(-1), 1);

    // The pair: before (the frame of the last send) + after (the newest one).
    setPendingFrame("c1", jpeg);
    await takeFrameLine("c1");
    assert.equal(uploads.length, 4);
    assert.equal(seen.at(-1), 2);

    // Switch off again: back to one frame, and the before is dropped.
    setFramePair("c1", false);
    setPendingFrame("c1", jpeg);
    await takeFrameLine("c1");
    assert.equal(uploads.length, 5);
    assert.equal(seen.at(-1), 1);
  } finally {
    globalThis.fetch = real;
    off();
  }
});
