import assert from "node:assert/strict";
import { test } from "node:test";
import { measureNotes, measureProgress, measureRows, nativeStateLine, verdictText, type Measure } from "./native-capture-view.js";

const n = { frames: 90, fps: 30, p50Ms: 12, p95Ms: 20, kbps: 3000, cpuPct: 4 };
const m: Measure = { at: "2026-12-09T10:00:00.000Z", seconds: 10, platform: "win32", native: n, jpeg: { ...n, p50Ms: 70 }, gpuEncodePct: 6, verdict: "native-better", notes: [] };

test("state line: a word and a tone for every state, Hebrew and English, with the reason", () => {
  assert.deepEqual(nativeStateLine({ state: "off" }, false), { text: "Off: JPEG", tone: "muted" });
  assert.deepEqual(nativeStateLine({ state: "off" }, true), { text: "כבוי: JPEG", tone: "muted" });
  assert.equal(nativeStateLine({ state: "on", encoder: "MediaFoundation (X)" }, false).tone, "good");
  assert.match(nativeStateLine({ state: "on", encoder: "MediaFoundation (X)" }, true).text, /MediaFoundation \(X\)/);
  assert.match(nativeStateLine({ state: "fallback", reason: "ACCESS_LOST" }, false).text, /after 3 failures \(ACCESS_LOST\)/);
  assert.match(nativeStateLine({ state: "unavailable", reason: "no hardware" }, true).text, /לא זמין.*no hardware/);
});

test("rows: native beside JPEG, the GPU line only for native, dashes where a path did not run", () => {
  const rows = measureRows(m, false);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0], { label: "Frame time (p50)", native: "12 ms", jpeg: "70 ms" });
  assert.deepEqual(rows[4], { label: "GPU video encode", native: "6 %", jpeg: "-" });
  const none = measureRows({ ...m, native: undefined }, true);
  assert.deepEqual(none[0]!.native, "-");
  assert.deepEqual(none[4]!.native, "-");
});

test("verdicts and notes are worded in both languages", () => {
  for (const v of ["native-better", "similar", "native-worse", "no-native", "no-data"] as const) {
    assert.ok(verdictText(v, true).length > 5);
    assert.notEqual(verdictText(v, true), verdictText(v, false));
  }
  const notes = measureNotes({ ...m, notes: ["idle-native", "gpu-na", "no-native", "native-stopped"], nativeReason: "no hardware" }, false);
  assert.equal(notes.length, 4);
  assert.match(notes[2]!, /no hardware/);
});

test("progress: two phases of the seconds asked, never 100 until the result arrives", () => {
  assert.equal(measureProgress({ startedAt: 1000, seconds: 10 }, 1000), 0);
  assert.equal(measureProgress({ startedAt: 1000, seconds: 10 }, 11_000), 50);
  assert.equal(measureProgress({ startedAt: 1000, seconds: 10 }, 99_000), 99);
  assert.equal(measureProgress({ startedAt: 5000, seconds: 10 }, 1000), 0);
});
