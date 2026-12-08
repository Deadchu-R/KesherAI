import assert from "node:assert/strict";
import test from "node:test";
import { MOE_CATALOG, markMoeCatalog } from "./moe-catalog.js";
import { isRepoId } from "./pick-source.js";

test("every entry has a real-looking repo, Hebrew and English text, and a stated licence", () => {
  assert.ok(MOE_CATALOG.length >= 2);
  const ids = new Set<string>();
  for (const e of MOE_CATALOG) {
    assert.ok(isRepoId(e.repo), e.repo);
    assert.ok(e.note.en && e.note.he && e.license);
    assert.ok(e.activeB < e.totalB && e.sizeGb > 0 && e.parts >= 1);
    assert.ok(!ids.has(e.id));
    ids.add(e.id);
  }
});

test("a licence that is not a standard open one is flagged", () => {
  assert.equal(MOE_CATALOG.find((e) => e.id === "qwen4-35b-a3b")?.licenseOpen, true);
  assert.equal(MOE_CATALOG.find((e) => e.id === "qwen38-flash-next")?.licenseOpen, false);
});

test("3090 24 GB + 96 GB RAM: both need offload, neither is too big", () => {
  for (const r of markMoeCatalog(24, 96)) assert.deepEqual([r.needsOffload, r.tooBig], [true, false], r.id);
});

test("a 48 GB card holds the 35B whole; 12 GB + 16 GB RAM cannot hold Flash-Next", () => {
  const big = markMoeCatalog(48, 64);
  assert.equal(big.find((r) => r.id === "qwen4-35b-a3b")?.needsOffload, false);
  const small = markMoeCatalog(12, 16);
  assert.equal(small.find((r) => r.id === "qwen38-flash-next")?.tooBig, true);
  assert.equal(small.find((r) => r.id === "qwen4-35b-a3b")?.tooBig, true);
});

test("no graphics card: everything runs from RAM, so it needs offload", () => {
  const r = markMoeCatalog(0, 128).find((x) => x.id === "qwen4-35b-a3b")!;
  assert.deepEqual([r.needsOffload, r.tooBig], [true, false]);
});
