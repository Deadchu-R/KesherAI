import { test } from "node:test";
import assert from "node:assert/strict";
import { ALIVE_EVERY_MS, ALIVE_FAST_MS, aliveDelayMs, heapHolders, memLine, sampleMemory, type HeapNode } from "./heap-report.js";

const MB = 1024 ** 2;
const node = (functionName: string, url: string, selfSize: number, children: HeapNode[] = []): HeapNode => ({ callFrame: { functionName, url, lineNumber: 9 }, selfSize, children });

test("heapHolders: the biggest holders first, with their stack newest frame first", () => {
  const head = node("", "", 0, [node("load", "C:\\app\\dist\\knowledge.js", 5 * MB, [node("parse", "dist/x.js", 40 * MB)]), node("small", "dist/y.js", MB)]);
  const top = heapHolders(head, 2);
  assert.equal(top.length, 2);
  assert.equal(top[0]!.size, 40 * MB);
  assert.equal(top[0]!.stack, "parse dist/x.js:10 < load dist/knowledge.js:10");
});

test("memLine: one short line in MB with the top holder's newest frame", () => {
  const line = memLine({ rss: 2600 * MB, heapUsed: 700 * MB, external: 1100 * MB, arrayBuffers: 900 * MB }, 4096 * MB, { size: 40 * MB, stack: "parse dist/x.js:10 < load dist/knowledge.js:10" });
  assert.equal(line, "[perf] mem rss=2600 heap=700 lim=4096 ext=1100 ab=900 top=parse dist/x.js:10(40MB)");
  assert.equal(memLine({ rss: MB, heapUsed: MB, external: 0, arrayBuffers: 0 }, MB), "[perf] mem rss=1 heap=1 lim=1 ext=0 ab=0");
});

test("aliveDelayMs: 5 s under 70% of the heap limit, 1 s above it", () => {
  assert.equal(aliveDelayMs(0, 4096 * MB), ALIVE_EVERY_MS);
  assert.equal(aliveDelayMs(70 * MB, 100 * MB), ALIVE_EVERY_MS);
  assert.equal(aliveDelayMs(71 * MB, 100 * MB), ALIVE_FAST_MS);
  assert.equal(aliveDelayMs(100 * MB, 100 * MB), ALIVE_FAST_MS);
  assert.equal(aliveDelayMs(100 * MB, 0), ALIVE_EVERY_MS);
});

test("sampleMemory: one sample with the usage and the heap limit", () => {
  const sample = sampleMemory();
  assert.ok(sample.usage.heapUsed >= 0);
  assert.ok(sample.heapLimit > 0);
});
