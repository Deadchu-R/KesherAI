import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { GroundResult } from "./vision-ground.js";
import { groundLabel, resolveGround, type GroundHost, type Shot } from "./ground-target.js";

const shot: Shot = { png: Buffer.alloc(1), width: 800, height: 600 };

describe("resolveGround", () => {
  it("returns engine tier when the engine bridge answers", async () => {
    const host: GroundHost = {
      engineFind: async (q) => (q === "PlayerStart" ? { x: 100, y: 200, box: [80, 180, 40, 40], label: "PlayerStart", confidence: 0.95 } : undefined),
      uiaFind: async () => ({ x: 10, y: 10, label: "wrong", ref: "u1" }),
      vlmGround: async () => ({ found: true, x: 0, y: 0, ms: 1, model: "vlm" }),
      shoot: async () => shot,
      now: () => 1000,
    };
    const r = await resolveGround("PlayerStart", host);
    assert.equal(r.found, true);
    if (!r.found) return;
    assert.equal(r.tier, "engine");
    assert.deepEqual(r.rect, [80, 180, 40, 40]);
    assert.equal(r.confidence, 0.95);
    assert.equal(r.label, "PlayerStart");
  });

  it("falls through to UIA when engine returns undefined", async () => {
    let vlmCalled = false;
    const host: GroundHost = {
      engineFind: async () => undefined,
      uiaFind: async (q) => (q === "Save" ? { x: 300, y: 40, label: 'button "Save"', ref: "e12", box: [290, 30, 80, 20] } : undefined),
      vlmGround: async () => { vlmCalled = true; return { found: false, why: "should not run", ms: 1, model: "vlm" }; },
      shoot: async () => shot,
      now: () => 0,
    };
    const r = await resolveGround("Save", host);
    assert.equal(r.found, true);
    if (!r.found) return;
    assert.equal(r.tier, "uia");
    assert.equal(r.confidence, 1);
    assert.equal(vlmCalled, false);
  });

  it("falls through to VLM when engine and UIA miss", async () => {
    const host: GroundHost = {
      engineFind: async () => undefined,
      uiaFind: async () => undefined,
      vlmGround: async (_s, _q) => ({ found: true, x: 400, y: 300, box: [380, 280, 40, 40], confidence: 0.72, ms: 120, model: "qwen3-vl-8b" } satisfies GroundResult & { found: true }),
      shoot: async () => shot,
      now: () => 0,
    };
    const r = await resolveGround("the red play icon", host);
    assert.equal(r.found, true);
    if (!r.found) return;
    assert.equal(r.tier, "vlm");
    assert.equal(r.confidence, 0.72);
    assert.equal(r.label, "qwen3-vl-8b");
  });

  it("uses a default rect when the tier gives only a point", async () => {
    const host: GroundHost = {
      engineFind: async () => ({ x: 100, y: 200 }),
      now: () => 0,
    };
    const r = await resolveGround("something", host);
    assert.equal(r.found, true);
    if (!r.found) return;
    assert.deepEqual(r.rect, [84, 184, 32, 32]);
  });

  it("reports failure with the VLM's reason when all tiers miss", async () => {
    const host: GroundHost = {
      engineFind: async () => undefined,
      uiaFind: async () => undefined,
      vlmGround: async () => ({ found: false, why: "The model says it is not on the screen.", ms: 80, model: "vlm" }),
      shoot: async () => shot,
      now: () => 0,
    };
    const r = await resolveGround("missing thing", host);
    assert.equal(r.found, false);
    if (r.found) return;
    assert.match(r.why, /not on the screen/);
  });

  it("fails fast on an empty query without calling any tier", async () => {
    let called = false;
    const host: GroundHost = {
      engineFind: async () => { called = true; return undefined; },
      uiaFind: async () => { called = true; return undefined; },
      vlmGround: async () => { called = true; return { found: false, why: "", ms: 0, model: "" }; },
      shoot: async () => shot,
    };
    const r = await resolveGround("   ", host);
    assert.equal(r.found, false);
    assert.equal(called, false);
  });

  it("continues to the next tier when one throws", async () => {
    const host: GroundHost = {
      engineFind: async () => { throw new Error("bridge offline"); },
      uiaFind: async () => ({ x: 10, y: 20, label: "Notepad", ref: "u1" }),
      now: () => 0,
    };
    const r = await resolveGround("Notepad", host);
    assert.equal(r.found, true);
    if (!r.found) return;
    assert.equal(r.tier, "uia");
  });

  it("says no tier available when none are wired", async () => {
    const r = await resolveGround("anything", { now: () => 0 });
    assert.equal(r.found, false);
    if (r.found) return;
    assert.match(r.why, /No grounding tier/);
  });
});

describe("groundLabel", () => {
  it("shows Engine / מנוע for the engine tier", () => {
    const label = groundLabel({ found: true, rect: [0, 0, 1, 1], tier: "engine", confidence: 0.9, ms: 1, label: "Door" });
    assert.ok(label.startsWith("Engine / מנוע"));
    assert.ok(label.includes("90%"));
    assert.ok(label.includes("Door"));
  });

  it("shows UIA / נגישות for the accessibility tier", () => {
    const label = groundLabel({ found: true, rect: [0, 0, 1, 1], tier: "uia", confidence: 1, ms: 1 });
    assert.ok(label.startsWith("UIA / נגישות"));
    assert.ok(label.includes("100%"));
  });

  it("shows Vision / חזון for the vision tier without confidence", () => {
    const label = groundLabel({ found: true, rect: [0, 0, 1, 1], tier: "vlm", ms: 120, label: "qwen3-vl-8b" });
    assert.ok(label.startsWith("Vision / חזון"));
    assert.ok(!label.includes("%"));
    assert.ok(label.includes("qwen3-vl-8b"));
  });
});