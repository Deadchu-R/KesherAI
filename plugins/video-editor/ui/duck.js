// The video editor's audio ducking, as pure functions (no page, no clock): how far the music is lowered under the voice
// (depth, dB) and how loud the voice has to be (threshold, dB). packages/core/src/video-duck.ts holds the export's copy
// (a test keeps the two the same). The player lowers the music by `gain(depth)` while the voice is louder than the
// threshold (`envelope` / `levelAt` of the clip's own sound; a transcript line stands in until the sound is read), as
// the export's side-chain compressor listens to the real voice level.
(function () {
  "use strict";

  const RANGE = { depth: { min: 3, max: 30, def: 10 }, threshold: { min: -50, max: -10, def: -30 } };
  /** How fast the music goes down when the voice starts and comes back when it stops, in ms (the export's side-chain attack / release). */
  const TIMING = { attack: { min: 5, max: 200, def: 20 }, release: { min: 50, max: 2000, def: 400 } };
  const round1 = (x) => Math.round(x * 10) / 10;

  /** Both numbers from anything saved or sent: finite, in range, missing ones at the default. */
  function clean(given) {
    const g = given && typeof given === "object" ? given : {};
    const pick = (n) => (typeof g[n] === "number" && Number.isFinite(g[n]) ? round1(Math.min(RANGE[n].max, Math.max(RANGE[n].min, g[n]))) : RANGE[n].def);
    return { depth: pick("depth"), threshold: pick("threshold") };
  }

  /** Attack and release in whole ms from anything saved or sent: finite, in range, missing ones at the default. */
  function cleanTiming(given) {
    const g = given && typeof given === "object" ? given : {};
    const pick = (n) => (typeof g[n] === "number" && Number.isFinite(g[n]) ? Math.round(Math.min(TIMING[n].max, Math.max(TIMING[n].min, g[n]))) : TIMING[n].def);
    return { attack: pick("attack"), release: pick("release") };
  }

  /**
   * The music's gain one step later (the player's version of the compressor's attack and release): `current` moves toward
   * `target` along an exponential, going down (target lower) at the attack time and back up at the release time. A time is
   * about how long it takes to get most of the way (the constant is a third of it). `dtMs` is the time since the last step.
   */
  function follow(current, target, dtMs, attack, release) {
    if (current === target || !(dtMs > 0)) return target;
    const t = cleanTiming({ attack, release });
    const tau = (target < current ? t.attack : t.release) / 3;
    const next = target + (current - target) * Math.exp(-dtMs / tau);
    return Math.abs(next - target) < 0.001 ? target : next;
  }

  /** The multiplier the player gives the music while the voice is on. */
  function gain(depth) {
    return 10 ** (-clean({ depth }).depth / 20);
  }

  /**
   * The depth keys from anything saved or sent: { t, v } with `t` seconds on the timeline and `v` the depth in dB (kept
   * in range). The curve code is keyframes.js's, so the saved shape and the export's check are the same.
   */
  function cleanKeys(given) {
    return globalThis.KKeyframes.clean(given, RANGE.depth.min, RANGE.depth.max);
  }

  /** The depth (dB) at timeline second `t`: the keys' curve (linear unless a key says ease / hold), else `base`. */
  function depthAt(keys, t, base = RANGE.depth.def) {
    const k = cleanKeys(keys);
    return k.length ? clean({ depth: globalThis.KKeyframes.valueAt(k, t, base) }).depth : clean({ depth: base }).depth;
  }

  /** The multiplier for the music at second `t` while the voice is on, by the keys (or the fixed depth `base`). */
  function gainAt(keys, t, base = RANGE.depth.def) {
    return gain(depthAt(keys, t, base));
  }

  /** The keys with one at `t` set to `depth` (a key already there is replaced). */
  function setKey(keys, t, depth) {
    return globalThis.KKeyframes.addKey(cleanKeys(keys), Math.max(0, t), clean({ depth }).depth, undefined, RANGE.depth.min, RANGE.depth.max);
  }

  /** The length of one step of a voice envelope, in seconds. */
  const STEP = 0.05;

  /** The loudness of a sound over time: one RMS level in dB per {@link STEP}, over all its channels (arrays of samples). */
  function envelope(channels, rate) {
    const size = Math.max(1, Math.round(rate * STEP)), length = channels[0]?.length ?? 0;
    const out = new Float32Array(Math.ceil(length / size));
    for (let i = 0; i < out.length; i++) {
      const from = i * size, to = Math.min(length, from + size);
      let sum = 0;
      for (const ch of channels) for (let n = from; n < to; n++) sum += ch[n] * ch[n];
      out[i] = 10 * Math.log10(sum / ((to - from) * channels.length) || 1e-12);
    }
    return out;
  }

  /** The level (dB) of an envelope at second `t` of its sound; silence outside it. */
  const levelAt = (env, t) => (t >= 0 && env[Math.floor(t / STEP)] !== undefined ? env[Math.floor(t / STEP)] : -120);

  /**
   * The waveform of one clip for its lane: `bars` heights 0..1 (from -48 dB up to 0 dB) of the envelope between the
   * source seconds `from` and `to`, at the clip's volume `vol`.
   */
  function waveBars(env, from, to, bars, vol = 1) {
    const out = [], n = Math.max(0, Math.floor(bars)), step = (to - from) / (n || 1), up = 20 * Math.log10(vol || 1e-6);
    for (let i = 0; i < n; i++) {
      let db = -120;
      for (let t = from + i * step, end = t + step; ; t += STEP) {
        db = Math.max(db, levelAt(env, t));
        if (t + STEP >= end) break;
      }
      out.push(Math.min(1, Math.max(0, (db + up + 48) / 48)));
    }
    return out;
  }

  /** A clip's volume from where its gain line was dragged: `up` 0 (bottom of the lane) to 1 (top) is 0 to 200%, in steps of 5%, sticking to 100%. */
  function gainFromLine(up) {
    const v = Math.min(2, Math.max(0, Number(up) * 2 || 0));
    return Math.abs(v - 1) < 0.08 ? 1 : Math.round(v * 20) / 20;
  }

  globalThis.KDuck = { waveBars, gainFromLine, RANGE, TIMING, cleanTiming, follow, clean, gain, cleanKeys, depthAt, gainAt, setKey, envelope, levelAt };
})();
