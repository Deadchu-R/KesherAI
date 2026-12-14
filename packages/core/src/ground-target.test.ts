import assert from "node:assert/strict";
import test from "node:test";
import { groundTarget } from "./ground-target.js";

test("a projected point stops both fallbacks", async () => {
  const calls: string[] = [];
  const target = await groundTarget({
    engine: async () => ({ x: 0, y: 12 }),
    uia: async () => { calls.push("uia"); return undefined; },
    vlm: async () => { calls.push("vlm"); return undefined; },
  });
  assert.deepEqual(calls, []);
  assert.equal(target?.tier, "engine");
  assert.deepEqual(target?.rect, [0, 12, 1, 1]);
});

test("an offline editor falls through to UIA and preserves the control bounds", async () => {
  const target = await groundTarget({
    engine: async () => { throw new Error("offline"); },
    uia: async () => ({ x: 5, y: 6, box: [0, 0, 10, 12] }),
    vlm: async () => assert.fail("unexpected screenshot"),
  });
  assert.equal(target?.tier, "uia");
  assert.deepEqual(target?.rect, [0, 0, 10, 12]);
});

test("vision runs last and keeps its reported confidence", async () => {
  const calls: string[] = [];
  const target = await groundTarget({
    engine: async () => { calls.push("engine"); return undefined; },
    uia: async () => { calls.push("uia"); return undefined; },
    vlm: async () => { calls.push("vlm"); return { x: 1, y: 2, confidence: 0.8 }; },
  });
  assert.deepEqual(calls, ["engine", "uia", "vlm"]);
  assert.equal(target?.tier, "vlm");
  assert.equal(target?.confidence, 0.8);
});
