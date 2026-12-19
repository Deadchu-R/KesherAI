import { test } from "node:test";
import assert from "node:assert/strict";
import { groundTarget, isHit, type TierLookup } from "./ground-target.js";

/** A fake tier that records it was asked. */
function fake(answer: Awaited<ReturnType<TierLookup>> | Error, asked: string[], name: string): TierLookup {
  return async () => {
    asked.push(name);
    if (answer instanceof Error) throw answer;
    return answer;
  };
}

test("groundTarget answers from the engine first and does not ask the other tiers", async () => {
  const asked: string[] = [];
  const r = await groundTarget("the door", {
    engine: fake({ rect: [100, 200, 40, 80], label: 'GameObject "Door"', ref: "go:12" }, asked, "engine"),
    uia: fake({ x: 1, y: 1, label: "x" }, asked, "uia"),
    vision: fake({ x: 2, y: 2, label: "y" }, asked, "vision"),
  });
  assert.deepEqual(asked, ["engine"]);
  assert.ok(isHit(r));
  assert.deepEqual(r, { rect: [100, 200, 40, 80], x: 120, y: 240, tier: "engine", confidence: 1, label: 'GameObject "Door"', ref: "go:12" });
});

test("groundTarget falls through engine → UIA → vision and keeps each reason", async () => {
  const asked: string[] = [];
  const r = await groundTarget("the Save button", {
    engine: fake(new Error("no engine open"), asked, "engine"),
    uia: fake(undefined, asked, "uia"),
    vision: fake({ x: 50, y: 60, confidence: 0.8, label: "the Save button", model: "qwen3-vl" }, asked, "vision"),
  });
  assert.deepEqual(asked, ["engine", "uia", "vision"]);
  assert.ok(isHit(r));
  assert.equal(r.tier, "vision");
  assert.deepEqual(r.rect, [50, 60, 1, 1]);
  assert.equal(r.confidence, 0.8);
  assert.equal(r.model, "qwen3-vl");
});

test("groundTarget uses UIA when there is no engine tier (Notepad)", async () => {
  const r = await groundTarget("Save", { uia: async () => ({ x: 10, y: 20, rect: [0, 10, 20, 20], label: 'Button "Save"', ref: "u3" }) });
  assert.ok(isHit(r));
  assert.equal(r.tier, "uia");
  assert.equal(r.x, 10);
  assert.equal(r.confidence, 1);
});

test("groundTarget says why every tier missed; vision without confidence stays unknown", async () => {
  const miss = await groundTarget("x", { engine: async () => ({ none: "not in the scene" }), vision: async () => ({ none: "not on the screen" }) });
  assert.deepEqual(miss, { found: false, why: { engine: "not in the scene", vision: "not on the screen" } });
  const hit = await groundTarget("x", { vision: async () => ({ rect: [0, 0, 10, 10], label: "x" }) });
  assert.ok(isHit(hit));
  assert.equal(hit.confidence, undefined);
  assert.equal(hit.x, 5);
});

test("groundTarget stops when the signal is aborted", async () => {
  const c = new AbortController();
  c.abort();
  const r = await groundTarget("x", { uia: async () => assert.fail("not asked") }, c.signal);
  assert.equal(isHit(r), false);
});
