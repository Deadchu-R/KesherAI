import { test } from "node:test";
import assert from "node:assert/strict";
import { patternHashOf, SAMPLE_LINES, surgeBuckets, topSurges, BURST_WINDOW_MS } from "./log-burst.js";

test("2,000 identical lines in one second become one surge bucket with count 2000 and 3 sample lines", () => {
  const start = Date.UTC(2026, 11, 11, 9, 0, 0);
  const entries = Array.from({ length: 2000 }, (_, i) => ({ msg: "worker retry failed", t: start + Math.floor((i * 1000) / 2000) }));
  const buckets = surgeBuckets(entries);
  assert.equal(buckets.length, 1, "one window, one bucket");
  assert.equal(buckets[0]!.count, 2000);
  assert.equal(buckets[0]!.firstSeen, start);
  assert.equal(buckets[0]!.sampleLines.length, SAMPLE_LINES);
  assert.equal(buckets[0]!.sampleLines.length, 3, "three preserved sample lines");
  assert.deepEqual(buckets[0]!.sampleLines, ["worker retry failed", "worker retry failed", "worker retry failed"]);
});

test("a window closes after windowMs: the next line opens a new bucket, only the first samples are kept", () => {
  const t0 = 1_000_000;
  const buckets = surgeBuckets([
    { msg: "task 1 failed", t: t0 },
    { msg: "task 2 failed", t: t0 + 100 },
    { msg: "task 3 failed", t: t0 + 200 },
    { msg: "task 4 failed", t: t0 + 300 },
    { msg: "task 5 failed", t: t0 + BURST_WINDOW_MS + 1 },
  ]);
  assert.equal(buckets.length, 2, "the line after the window is a new bucket");
  assert.equal(buckets[0]!.count, 4);
  assert.equal(buckets[0]!.firstSeen, t0);
  assert.deepEqual(buckets[0]!.sampleLines, ["task 1 failed", "task 2 failed", "task 3 failed"]);
  assert.equal(buckets[1]!.count, 1);
  assert.equal(buckets[1]!.firstSeen, t0 + BURST_WINDOW_MS + 1);
  assert.equal(buckets[1]!.patternHash, buckets[0]!.patternHash, "same pattern, next window");
});

test("patternHashOf follows the line's shape, not its numbers, and untimed lines are left out", () => {
  assert.equal(patternHashOf("retry 84 failed"), patternHashOf("retry 85 failed"));
  assert.notEqual(patternHashOf("retry 84 failed"), patternHashOf("cache miss"));
  assert.deepEqual(surgeBuckets([{ msg: "untimed" }, { msg: "untimed" }]), [], "no time, no window");
});

test("topSurges: only real bursts (count 2000) are emitted, biggest first; a trickle below the minimum is dropped", () => {
  const start = 5_000_000;
  const out = topSurges([
    ...Array.from({ length: 3 }, (_, i) => ({ msg: `odd line ${i}`, t: start + i * 10 })),
    ...Array.from({ length: 2000 }, (_, i) => ({ msg: "worker retry failed", t: start + Math.floor((i * 1000) / 2000) })),
  ]);
  assert.equal(out.length, 1, "the 3-line trickle is not a surge");
  assert.equal(out[0]!.count, 2000);
});
