import { test } from "node:test";
import assert from "node:assert/strict";
import { CaptureMeter } from "./capture-meter.js";

test("CaptureMeter: fps, percentiles, bandwidth and CPU over the window (same numbers as the Rust meter)", () => {
  let us = 0;
  const m = new CaptureMeter(1000, () => us);
  for (let i = 0; i <= 30; i++) {
    us += 3330; // 10 % of one core at 33.3 ms a frame
    m.record(i * 33.3, i === 30 ? 40 : 8, 10_000);
  }
  const s = m.summary();
  assert.ok(Math.abs(s.fps - 30) < 0.5, JSON.stringify(s));
  assert.equal(s.p50Ms, 8);
  assert.equal(s.p95Ms, 8);
  assert.ok(Math.abs(s.kbps - 2402) < 5, JSON.stringify(s));
  assert.ok(Math.abs(s.cpuPct - 10) < 0.5, JSON.stringify(s));
  m.record(5000, 9, 1);
  assert.equal(m.summary().fps, 0, "old frames left the window");
  assert.equal(new CaptureMeter().summary().kbps, 0);
});
