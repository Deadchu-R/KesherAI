import assert from "node:assert/strict";
import test from "node:test";
import { vramLine, type VramFit } from "./vram-fit.js";

const base: VramFit = { fit: "gpu", needGb: 6.4, weightsGb: 4.9, kvGb: 1, contextTokens: 8192, trainedContext: 131072, maxGpuContext: 131072, layers: 32, moe: false };

test("fits: the parts and the largest context on the card", () => {
  const l = vramLine(base);
  assert.equal(l?.tone, "ok");
  assert.match(l!.en, /8k context \(4\.9 \+ 1\.0 GB context memory\); up to 128k tokens/);
  assert.match(l!.he, /128k/);
});

test("partial: says it is slower and the context that would fit", () => {
  const l = vramLine({ ...base, fit: "partial", needGb: 30, maxGpuContext: 4096, moe: true });
  assert.equal(l?.tone, "warn");
  assert.match(l!.en, /slower\. Up to a 4k context it fits whole\. Mixture of experts/);
  const none = vramLine({ ...base, fit: "partial", maxGpuContext: 0 });
  assert.doesNotMatch(none!.en, /Up to/);
});

test("too big and unknown", () => {
  assert.equal(vramLine({ ...base, fit: "too-big" })?.tone, "bad");
  assert.equal(vramLine({ ...base, fit: "unknown" }), undefined);
});
