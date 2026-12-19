import { test } from "node:test";
import assert from "node:assert/strict";
import { planDownscale, planZoom, tokenSaving, visualTokens } from "./media-plan.js";

test("media-plan: a 4K picture shrinks to 1568 px and saves at least 60% of visual tokens", () => {
  assert.deepEqual(planDownscale(3840, 2160), { width: 1568, height: 882, scaled: true });
  assert.ok(tokenSaving(3840, 2160) >= 0.6);
  assert.equal(visualTokens(3840, 2160), Math.ceil((1568 * 882) / 750));
});

test("media-plan: small pictures are not enlarged", () => {
  assert.deepEqual(planDownscale(800, 600), { width: 800, height: 600, scaled: false });
  assert.equal(tokenSaving(800, 600), 0);
});

test("media-plan: zoom crop stays inside the picture", () => {
  assert.deepEqual(planZoom({ width: 3840, height: 2160 }, 0, 0, 4), { x: 0, y: 0, width: 960, height: 540 });
  assert.deepEqual(planZoom({ width: 3840, height: 2160 }, 3840, 2160, 4), { x: 2880, y: 1620, width: 960, height: 540 });
});
