// The master bus panel's state, as pure data (no DOM, no clock): the master gain in dB, the limiter ceiling,
// mute and solo, a peak hold that decays over time, and a short-term loudness readout fed from loudness.js values.
// Every function returns a new state object and never changes the one it is given, so a panel can keep the old
// state for undo and compare by value. The units follow mixer.js and loudness.js: gains in dB (0 = as is, a factor
// of 10^(dB/20)), the ceiling in dBFS (-24 … 0, default -1 like makeLimiter), peaks in dB with a -120 floor (like
// toDb), and loudness in LUFS (KLoudness result().shortTerm). Library only: nothing here is wired to a page yet.
// The tests (plugins/sound-editor/ui/master-panel.test.js) run this same file.

/** The lowest master gain allowed, in dB. */
export const MASTER_GAIN_MIN_DB = -60;
/** The highest master gain allowed, in dB. */
export const MASTER_GAIN_MAX_DB = 12;
/** The lowest limiter ceiling allowed, in dBFS. */
export const CEILING_DB_MIN = -24;
/** The highest limiter ceiling allowed, in dBFS. */
export const CEILING_DB_MAX = 0;
/** The floor a peak falls to when nothing has been heard (the same -120 dB as mixer.js `toDb`). */
export const PEAK_FLOOR_DB = -120;
/** How fast the peak hold falls, in dB per second (the same 20 as mixer.js `meterFall`). */
export const PEAK_DECAY_DB_PER_SEC = 20;

/** Clamps a master gain to its range, or 0 dB when it is not a number. */
export function clampGainDb(db) {
  return Number.isFinite(db) ? Math.min(MASTER_GAIN_MAX_DB, Math.max(MASTER_GAIN_MIN_DB, db)) : 0;
}

/** Clamps a limiter ceiling to -24 … 0 dBFS, or -1 dBFS when it is not a number. */
export function clampCeilingDb(db) {
  return Number.isFinite(db) ? Math.min(CEILING_DB_MAX, Math.max(CEILING_DB_MIN, db)) : -1;
}

/** The linear factor of a gain in dB (0 dB = 1, -6 dB ≈ 0.501). */
export function gainFactor(db) {
  return Math.pow(10, clampGainDb(db) / 20);
}

/**
 * A fresh master panel state. `gainDb` and `ceilingDb` are clamped to their ranges; `peakDecayDbPerSec` is
 * clamped to 0 … 200 (default 20). The peak hold starts at the -120 floor and the short-term loudness is unknown.
 * @param {{gainDb?: number, ceilingDb?: number, muted?: boolean, solo?: boolean, peakDecayDbPerSec?: number}} [options]
 * @returns {{gainDb: number, ceilingDb: number, muted: boolean, solo: boolean, peakDb: number, peakHoldDb: number, peakDecayDbPerSec: number, shortTermLufs: number | null}}
 */
export function createMasterPanel(options = {}) {
  return {
    gainDb: clampGainDb(options.gainDb),
    ceilingDb: clampCeilingDb(options.ceilingDb),
    muted: options.muted === true,
    solo: options.solo === true,
    peakDb: PEAK_FLOOR_DB,
    peakHoldDb: PEAK_FLOOR_DB,
    peakDecayDbPerSec: Number.isFinite(options.peakDecayDbPerSec)
      ? Math.min(200, Math.max(0, options.peakDecayDbPerSec))
      : PEAK_DECAY_DB_PER_SEC,
    shortTermLufs: null,
  };
}

/** A new state with the master gain set (clamped to -60 … 12 dB). */
export function setGainDb(state, db) {
  return { ...state, gainDb: clampGainDb(db) };
}

/** A new state with the limiter ceiling set (clamped to -24 … 0 dBFS). */
export function setCeilingDb(state, db) {
  return { ...state, ceilingDb: clampCeilingDb(db) };
}

/** A new state with the master muted or unmuted. */
export function setMuted(state, muted) {
  return { ...state, muted: muted === true };
}

/** A new state with the mute flipped. */
export function toggleMute(state) {
  return { ...state, muted: !state.muted };
}

/** A new state with the master solo set. */
export function setSolo(state, solo) {
  return { ...state, solo: solo === true };
}

/** A new state with the solo cleared (the master is no longer soloed). */
export function clearSolo(state) {
  return { ...state, solo: false };
}

/** Whether the master bus passes sound: false only when muted. */
export function isAudible(state) {
  return !state.muted;
}

/** The gain the master bus applies now: 0 when muted, else the linear factor of `gainDb`. */
export function effectiveGain(state) {
  return state.muted ? 0 : gainFactor(state.gainDb);
}

/**
 * One sample through the master bus: the master gain, then the limiter ceiling (the sample is held at the
 * ceiling, never above it). A muted bus gives 0. A non-finite sample gives 0.
 */
export function applyMasterGain(state, value) {
  if (!Number.isFinite(value)) return 0;
  const ceiling = Math.pow(10, state.ceilingDb / 20);
  return Math.max(-ceiling, Math.min(ceiling, value * effectiveGain(state)));
}

/** The peak hold after `dtSec` seconds of decay, never below the -120 floor. */
function decayedHold(state, dtSec) {
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
  return Math.max(PEAK_FLOOR_DB, state.peakHoldDb - state.peakDecayDbPerSec * dt);
}

/**
 * A new state after a peak of `peakDb` dB was heard, `dtSec` seconds after the last reading: the instant peak
 * is stored, and the hold jumps to it when it is higher, else it decays from where it was.
 */
export function observePeak(state, peakDb, dtSec = 0) {
  const instant = Number.isFinite(peakDb) ? Math.max(PEAK_FLOOR_DB, peakDb) : PEAK_FLOOR_DB;
  return { ...state, peakDb: instant, peakHoldDb: Math.max(decayedHold(state, dtSec), instant) };
}

/** A new state after `dtSec` seconds with no new peak: only the hold decays. */
export function tick(state, dtSec = 0) {
  return { ...state, peakHoldDb: decayedHold(state, dtSec) };
}

/** A new state with the peak and the hold cleared back to the -120 floor. */
export function resetPeak(state) {
  return { ...state, peakDb: PEAK_FLOOR_DB, peakHoldDb: PEAK_FLOOR_DB };
}

/** A new state with the short-term loudness set (LUFS, as from loudness.js); a non-finite value clears it. */
export function setShortTerm(state, lufs) {
  return { ...state, shortTermLufs: Number.isFinite(lufs) ? lufs : null };
}

/**
 * A new state fed from a loudness.js reading (`KLoudness` `result()`): the short-term loudness is taken from
 * its `shortTerm` field (null when the reading has none, e.g. a sound under 400 ms).
 */
export function feedLoudness(state, reading) {
  return setShortTerm(state, reading && Number.isFinite(reading.shortTerm) ? reading.shortTerm : null);
}
