// Loudness in LUFS for the sound editor, after ITU-R BS.1770-4 (the number streaming services and EBU R128 use): the
// K-weighting filter (a high shelf for the head, then a high-pass for the low end), the mean square of each channel in
// 400 ms blocks every 100 ms, and the two-stage gate (-70 LUFS absolute, then 10 LU under the average of what is left).
// Pure functions on sample arrays, no audio device and no clock, so the page, a worker and a test run the same code
// (packages/core/src/sound-loudness.test.ts checks it against known signals). Like mixer.js it is a plain script that
// sets `globalThis.KLoudness`.
//
// Use: `const m = KLoudness.createMeter(rate, channelCount); m.push(blockChannels); ... m.result()`; `m.push` takes
// blocks of any size in order (the filter state carries on), so a long mix is read block by block with no second copy.
// Channels are weighted as in the standard: the first three (L, R, C) 1.0, a fourth and fifth (the surrounds) 1.41; a
// mono sound is measured as the one channel it is (so it reads 3 LU under the same signal in both ears).
(() => {
  /** The two K-weighting biquads for a sample rate, from the analogue prototypes of BS.1770-4 (the standard lists 48 kHz only). */
  function kWeighting(rate) {
    const shelfF = 1681.974450955533, shelfG = 3.999843853973347, shelfQ = 0.7071752369554196;
    let K = Math.tan((Math.PI * shelfF) / rate);
    const Vh = Math.pow(10, shelfG / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / shelfQ + K * K;
    const shelf = {
      b: [(Vh + (Vb * K) / shelfQ + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / shelfQ + K * K) / a0],
      a: [(2 * (K * K - 1)) / a0, (1 - K / shelfQ + K * K) / a0],
    };
    const hpF = 38.13547087602444, hpQ = 0.5003270373238773;
    K = Math.tan((Math.PI * hpF) / rate);
    a0 = 1 + K / hpQ + K * K;
    const high = { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / hpQ + K * K) / a0] };
    return [shelf, high];
  }

  /** A loudness in LUFS from a mean-square sum (the -0.691 offset of the standard), or -Infinity for none. */
  const lufsOf = (power) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);

  /**
   * A meter for one sound. Feed it the sound's channels in order, in blocks of any size.
   * @param {number} rate sample rate in Hz
   * @param {number} channels how many channels will be pushed (more than 5 are ignored)
   * @returns {{push: (block: Float32Array[]) => void, result: () => {lufs: number | null, blocks: number, shortTerm: number | null}}}
   *   `result().lufs` is the integrated loudness (null when the sound is shorter than 400 ms or silent, i.e. nothing passes
   *   the gate); `shortTerm` is the loudest 400 ms block's loudness (momentary max), null for none
   */
  function createMeter(rate, channels) {
    const chs = Math.max(1, Math.min(5, channels | 0)), stages = kWeighting(rate), hop = Math.max(1, Math.round(rate / 10));
    const weight = [1, 1, 1, 1.41, 1.41];
    // Per channel: the two filters' memory (direct form I) and the running sum of squares of the 100 ms hop in progress.
    const st = Array.from({ length: chs }, () => ({ z: [[0, 0, 0, 0], [0, 0, 0, 0]], sum: 0 }));
    const hops = []; // weighted mean square of each finished 100 ms hop, all channels added up
    let inHop = 0;
    function push(block) {
      const n = block[0]?.length ?? 0;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < chs; c++) {
          const src = block[Math.min(c, block.length - 1)];
          let x = src ? src[i] : 0;
          const s = st[c];
          for (let k = 0; k < 2; k++) {
            const f = stages[k], m = s.z[k], y = f.b[0] * x + f.b[1] * m[0] + f.b[2] * m[1] - f.a[0] * m[2] - f.a[1] * m[3];
            m[1] = m[0]; m[0] = x; m[3] = m[2]; m[2] = y;
            x = y;
          }
          s.sum += x * x;
        }
        if (++inHop === hop) {
          let p = 0;
          for (let c = 0; c < chs; c++) { p += weight[c] * (st[c].sum / hop); st[c].sum = 0; }
          hops.push(p);
          inHop = 0;
        }
      }
    }
    function result() {
      // A gating block is 4 hops (400 ms) and starts every hop; only whole blocks count (a trailing part of a hop is left out).
      const blocks = [];
      let run = 0;
      for (let i = 3; i < hops.length; i++) {
        run = i === 3 ? hops[0] + hops[1] + hops[2] + hops[3] : run + hops[i] - hops[i - 4];
        blocks.push(Math.max(0, run / 4));
      }
      const loud = blocks.filter((p) => lufsOf(p) > -70);
      if (!loud.length) return { lufs: null, blocks: blocks.length, shortTerm: null };
      const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
      const gate = lufsOf(mean(loud)) - 10, kept = loud.filter((p) => lufsOf(p) > gate);
      const lufs = lufsOf(mean(kept.length ? kept : loud));
      return { lufs: Number.isFinite(lufs) ? lufs : null, blocks: blocks.length, shortTerm: lufsOf(Math.max(...loud)) };
    }
    return { push, result };
  }

  /**
   * The integrated loudness of a whole sound.
   * @param {Float32Array[]} channels  @param {number} rate Hz
   * @returns {number | null} LUFS, or null for a silent or very short sound
   */
  function measure(channels, rate) {
    const m = createMeter(rate, channels.length);
    m.push(channels);
    return m.result().lufs;
  }

  /** The volume factor that moves a loudness of `lufs` to `target` (1 = unchanged); 1 when the loudness is unknown. */
  const gainFor = (lufs, target) => (lufs === null || !Number.isFinite(lufs) ? 1 : Math.pow(10, (target - lufs) / 20));

  /**
   * Finds the master volume that brings the mix to `target` LUFS. The measurement is called with a master volume and
   * returns the loudness the mix then has (the limiter, when on, included, so the answer is the real result); the gain
   * is corrected up to `passes` times because a limiter or a clip takes some of the loudness back.
   *
   * @param {(master: number) => number | null} measureAt loudness (LUFS) of the mix at a master volume, null if silent
   * @param {number} target LUFS to reach  @param {number} master the master volume now
   * @param {{maxMaster?: number, passes?: number, tolerance?: number}} [o] `maxMaster` the loudest master allowed (default 4),
   *   `passes` how many measurements at most (default 4), `tolerance` how close in LU counts as there (default 0.1)
   * @returns {{master: number, lufs: number | null, reached: boolean}} `reached` is false when the cap or the passes stopped it short
   */
  function fitToLufs(measureAt, target, master, o = {}) {
    const maxMaster = o.maxMaster ?? 4, passes = o.passes ?? 4, tol = o.tolerance ?? 0.1;
    let m = Math.max(0.001, master), lufs = measureAt(m);
    for (let i = 0; i < passes && lufs !== null && Math.abs(lufs - target) > tol; i++) {
      const next = Math.min(maxMaster, Math.max(0.001, m * gainFor(lufs, target)));
      if (next === m) break;
      m = next;
      lufs = measureAt(m);
    }
    return { master: m, lufs, reached: lufs !== null && Math.abs(lufs - target) <= tol };
  }

  // The 4x interpolation of the true-peak reading: for each quarter-sample phase, 12 taps of a Hann-windowed sinc.
  const PHASES = [0.25, 0.5, 0.75].map((f) => {
    const taps = Array.from({ length: 12 }, (_, k) => {
      const x = k - 5 - f;
      return (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 6));
    });
    const sum = taps.reduce((a, b) => a + b, 0);
    return taps.map((t) => t / sum);
  });

  /**
   * The true peak (BS.1770 annex 2): the loudest point of the wave BETWEEN the samples too, read with 4x oversampling,
   * which is what a converter or a lossy encoder will reach. Only the neighbourhood of loud samples is interpolated
   * (a point between quiet samples cannot be the peak), so a long sound stays quick.
   * @param {Float32Array[]} channels
   * @returns {number | null} dBTP, or null for silence
   */
  function truePeak(channels) {
    let peak = 0;
    for (const c of channels) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
    if (!peak) return null;
    const near = peak / 2;
    for (const c of channels) {
      for (let i = 0; i + 1 < c.length; i++) {
        if (Math.abs(c[i]) < near && Math.abs(c[i + 1]) < near) continue;
        for (const taps of PHASES) {
          let y = 0;
          for (let k = 0; k < 12; k++) { const j = i + k - 5; if (j >= 0 && j < c.length) y += taps[k] * c[j]; }
          peak = Math.max(peak, Math.abs(y));
        }
      }
    }
    return 20 * Math.log10(peak);
  }

  globalThis.KLoudness = { kWeighting, createMeter, measure, gainFor, fitToLufs, lufsOf, truePeak };
})();
