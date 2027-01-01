import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CEILING_DB_MAX,
  CEILING_DB_MIN,
  MASTER_GAIN_MAX_DB,
  MASTER_GAIN_MIN_DB,
  PEAK_FLOOR_DB,
  applyMasterGain,
  clearSolo,
  clampCeilingDb,
  clampGainDb,
  createMasterPanel,
  effectiveGain,
  feedLoudness,
  gainFactor,
  isAudible,
  observePeak,
  resetPeak,
  setCeilingDb,
  setGainDb,
  setMuted,
  setShortTerm,
  setSolo,
  tick,
  toggleMute,
} from "./master-panel.js";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test("a fresh panel starts at 0 dB gain, a -1 dBFS ceiling, unmuted, with no peak or loudness", () => {
  const s = createMasterPanel();
  assert.equal(s.gainDb, 0);
  assert.equal(s.ceilingDb, -1);
  assert.equal(s.muted, false);
  assert.equal(s.solo, false);
  assert.equal(s.peakDb, PEAK_FLOOR_DB);
  assert.equal(s.peakHoldDb, PEAK_FLOOR_DB);
  assert.equal(s.shortTermLufs, null);
  assert.equal(isAudible(s), true);
  assert.equal(effectiveGain(s), 1);
});

test("gain math: dB to a linear factor, and the gain applied to a sample", () => {
  near(gainFactor(0), 1);
  near(gainFactor(-6.020599913279624), 0.5, 1e-9);
  near(gainFactor(6.020599913279624), 2, 1e-9);
  near(gainFactor(20), gainFactor(MASTER_GAIN_MAX_DB), 1e-12); // clamped to the max
  near(gainFactor(-100), gainFactor(MASTER_GAIN_MIN_DB), 1e-12); // clamped to the min
  const s = setGainDb(createMasterPanel(), -6.020599913279624);
  near(applyMasterGain(s, 0.8), 0.4, 1e-9);
  near(applyMasterGain(s, -0.8), -0.4, 1e-9);
  assert.equal(applyMasterGain(s, NaN), 0);
});

test("gain and ceiling are clamped to their ranges, and bad values fall back", () => {
  assert.equal(clampGainDb(99), MASTER_GAIN_MAX_DB);
  assert.equal(clampGainDb(-99), MASTER_GAIN_MIN_DB);
  assert.equal(clampGainDb(NaN), 0);
  assert.equal(clampCeilingDb(5), CEILING_DB_MAX);
  assert.equal(clampCeilingDb(-99), CEILING_DB_MIN);
  assert.equal(clampCeilingDb(NaN), -1);
  assert.equal(setGainDb(createMasterPanel(), 99).gainDb, MASTER_GAIN_MAX_DB);
  assert.equal(setCeilingDb(createMasterPanel(), 5).ceilingDb, CEILING_DB_MAX);
});

test("the ceiling clamps the sample after the gain, never above it", () => {
  const s = setCeilingDb(createMasterPanel(), -6.020599913279624); // ceiling ≈ 0.5
  near(applyMasterGain(s, 0.9), 0.5, 1e-9);
  near(applyMasterGain(s, -0.9), -0.5, 1e-9);
  near(applyMasterGain(s, 0.4), 0.4, 1e-9); // under the ceiling: untouched
  // a gain that pushes a quiet sample over the ceiling is held at the ceiling
  const loud = setGainDb(s, 6.020599913279624);
  near(applyMasterGain(loud, 0.4), 0.5, 1e-9);
});

test("mute silences the bus and solo clears", () => {
  const s = createMasterPanel();
  const muted = setMuted(s, true);
  assert.equal(isAudible(muted), false);
  assert.equal(effectiveGain(muted), 0);
  assert.equal(applyMasterGain(muted, 0.9), 0);
  assert.equal(toggleMute(muted).muted, false);
  assert.equal(toggleMute(s).muted, true);
  assert.equal(setSolo(s, true).solo, true);
  assert.equal(clearSolo(setSolo(s, true)).solo, false);
  assert.equal(clearSolo(s).solo, false);
});

test("the peak hold jumps to a new peak and decays over time", () => {
  const s = observePeak(createMasterPanel(), -3, 0);
  assert.equal(s.peakDb, -3);
  assert.equal(s.peakHoldDb, -3);
  // 0.5 s at 20 dB/s falls 10 dB
  assert.equal(tick(s, 0.5).peakHoldDb, -13);
  // a quieter peak does not lower the hold, but the instant peak is stored
  const quieter = observePeak(s, -20, 0.5);
  assert.equal(quieter.peakDb, -20);
  assert.equal(quieter.peakHoldDb, -13);
  // a louder peak takes over at once
  assert.equal(observePeak(s, -1, 0.5).peakHoldDb, -1);
  // the hold never falls below the floor
  assert.equal(tick(s, 100).peakHoldDb, PEAK_FLOOR_DB);
  assert.equal(observePeak(createMasterPanel(), -200).peakDb, PEAK_FLOOR_DB);
  assert.equal(resetPeak(s).peakHoldDb, PEAK_FLOOR_DB);
  assert.equal(resetPeak(s).peakDb, PEAK_FLOOR_DB);
});

test("the short-term loudness is fed from loudness.js values", () => {
  const s = setShortTerm(createMasterPanel(), -14.2);
  assert.equal(s.shortTermLufs, -14.2);
  assert.equal(setShortTerm(s, NaN).shortTermLufs, null);
  assert.equal(feedLoudness(createMasterPanel(), { lufs: -14, blocks: 3, shortTerm: -13.5 }).shortTermLufs, -13.5);
  assert.equal(feedLoudness(createMasterPanel(), { lufs: null, blocks: 0, shortTerm: null }).shortTermLufs, null);
  assert.equal(feedLoudness(createMasterPanel(), null).shortTermLufs, null);
});

test("every function returns a new state and leaves the old one alone", () => {
  const s = createMasterPanel();
  const next = setGainDb(s, -6);
  assert.notEqual(next, s);
  assert.equal(s.gainDb, 0);
  assert.equal(next.gainDb, -6);
  assert.equal(observePeak(s, -3).peakHoldDb, -3);
  assert.equal(s.peakHoldDb, PEAK_FLOOR_DB);
  assert.equal(tick(s, 1).peakHoldDb, PEAK_FLOOR_DB);
});
