import test from "node:test";
import assert from "node:assert/strict";
import type { GroundResult } from "./vision-ground.js";
import type { Picture } from "./vision-find-tools.js";
import { groundTarget, type EngineBridge, type GroundHost } from "./ground-target.js";

const shot: Picture = { png: Buffer.alloc(8), width: 200, height: 100 };

function host(overrides?: Partial<GroundHost>): GroundHost {
  return {
    shoot: async () => shot,
    vision: () => undefined,
    ...overrides,
  };
}

test("ground-target: engine tier wins when it returns a rect", async () => {
  const engine: EngineBridge = { find: async () => ({ rect: [10, 20, 30, 40], label: "Door", confidence: 0.9 }) };
  const h = host({ treeMatch: async () => ({ x: 1, y: 1, label: "wrong", ref: "u1" }) });
  const r = await groundTarget({ query: "the door", engine, host: h });
  assert.equal(r.found, true);
  if (r.found) {
    assert.equal(r.tier, "engine");
    assert.deepEqual(r.rect, [10, 20, 30, 40]);
    assert.equal(r.label, "Door");
    assert.equal(r.confidence, 0.9);
  }
});

test("ground-target: falls through to UIA when engine misses", async () => {
  const engine: EngineBridge = { find: async () => undefined };
  const h = host({ treeMatch: async () => ({ x: 50, y: 60, label: "Save button", ref: "u7" }) });
  const r = await groundTarget({ query: "save", engine, host: h, pointRadius: 10 });
  assert.equal(r.found, true);
  if (r.found) {
    assert.equal(r.tier, "uia");
    assert.deepEqual(r.rect, [40, 50, 20, 20]);
    assert.equal(r.label, "Save button");
  }
});

test("ground-target: falls through to VLM when engine and UIA miss", async () => {
  const engine: EngineBridge = { find: async () => undefined };
  const h = host({
    treeMatch: async () => undefined,
    vision: () => ({
      ground: async (): Promise<GroundResult> => ({ found: true, x: 100, y: 80, box: [90, 70, 20, 20], ms: 1, model: "fake-vlm", confidence: 0.7 }),
    }),
  });
  const r = await groundTarget({ query: "play icon", engine, host: h });
  assert.equal(r.found, true);
  if (r.found) {
    assert.equal(r.tier, "vlm");
    assert.deepEqual(r.rect, [90, 70, 20, 20]);
    assert.equal(r.confidence, 0.7);
  }
});

test("ground-target: skips engine tier when no bridge is wired", async () => {
  const h = host({ treeMatch: async () => ({ x: 5, y: 5, label: "OK", ref: "u2" }) });
  const r = await groundTarget({ query: "ok", host: h, pointRadius: 5 });
  assert.equal(r.found, true);
  if (r.found) assert.equal(r.tier, "uia");
});

test("ground-target: reports not-found with vlm tier when all tiers miss", async () => {
  const engine: EngineBridge = { find: async () => undefined };
  const h = host({
    treeMatch: async () => undefined,
    vision: () => ({ ground: async (): Promise<GroundResult> => ({ found: false, why: "nothing matched", ms: 1, model: "fake" }) }),
  });
  const r = await groundTarget({ query: "missing", engine, host: h });
  assert.equal(r.found, false);
  if (!r.found) {
    assert.equal(r.tier, "vlm");
    assert.match(r.why, /nothing matched/);
  }
});

test("ground-target: reports missing vision model when only engine and UIA are absent", async () => {
  const h = host(); // no treeMatch, no vision
  const r = await groundTarget({ query: "anything", host: h });
  assert.equal(r.found, false);
  if (!r.found) {
    assert.equal(r.tier, "uia");
    assert.match(r.why, /No vision model/);
  }
});

test("ground-target: empty query short-circuits without calling any tier", async () => {
  let called = false;
  const engine: EngineBridge = { find: async () => { called = true; return undefined; } };
  const h = host({ treeMatch: async () => { called = true; return undefined; } });
  const r = await groundTarget({ query: "   ", engine, host: h });
  assert.equal(r.found, false);
  assert.equal(called, false);
});

test("ground-target: engine error falls through to UIA", async () => {
  const engine: EngineBridge = { find: async () => { throw new Error("editor closed"); } };
  const h = host({ treeMatch: async () => ({ x: 12, y: 12, label: "File", ref: "u3" }) });
  const r = await groundTarget({ query: "file", engine, host: h, pointRadius: 4 });
  assert.equal(r.found, true);
  if (r.found) assert.equal(r.tier, "uia");
});