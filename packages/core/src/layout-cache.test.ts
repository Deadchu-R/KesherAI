import { test } from "node:test";
import assert from "node:assert/strict";
import { VISION_MODELS } from "@kesher/shared";
import { LayoutActionCache, layoutHash } from "./layout-cache.js";
import { VisionGrounder } from "./vision-ground.js";

const qwen = VISION_MODELS.find((m) => m.id === "qwen3-vl-8b")!;

test("a repeat lookup on the same layout is served from SQLite without the model", async () => {
  const cache = new LayoutActionCache(":memory:");
  let calls = 0;
  const g = new VisionGrounder(
    async () => (calls++, { text: '{"point_2d": [500, 500]}', tokens: [{ token: "500", logprob: Math.log(0.9) }] }),
    Date.now,
    cache,
  );
  const req = { png: Buffer.from("page-a"), width: 100, height: 100, query: "Save" };
  const first = await g.ground(qwen, req);
  const second = await g.ground(qwen, req);
  assert.equal(calls, 1);
  assert.ok(first.found && second.found);
  if (first.found && second.found) {
    assert.equal(second.model, "layout-cache");
    assert.equal(second.x, first.x);
  }
  await g.ground(qwen, { ...req, png: Buffer.from("page-b") });
  assert.equal(calls, 2);
  assert.notEqual(layoutHash(Buffer.from("a"), 1, 1), layoutHash(Buffer.from("a"), 2, 1));
  cache.close();
});
