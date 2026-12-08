// The sound editor's multitrack mixer, as pure functions on sample arrays (no audio device, no clock), so the same
// code can run on the page, in an AudioWorklet block by block, or in a test.
//
// A track is { samples: Float32Array[], at, gain?, muted?, solo?, pan? }: its samples start `at` samples into the
// sound, at `gain` (1 = as recorded), and `pan` (-1 left … 1 right, 0 = untouched) moves it between two channels like
// a balance knob (the far side is turned down; the near side never gets louder, so a pan cannot clip on its own).
// "Solo" (Audition, Audacity): while any track is soloed, only the soloed tracks are heard with the base sound.
(function () {
  "use strict";

  /** The tracks that are heard: not muted, and (when any is soloed) only the soloed ones. */
  function audible(tracks) {
    const live = tracks.filter((t) => !t.muted);
    return live.some((t) => t.solo) ? live.filter((t) => t.solo) : live;
  }

  /** The gain of one track on output channel `ch` of `chs`: its volume times its balance (stereo output only). */
  function trackGain(t, ch, chs) {
    const g = Number.isFinite(t.gain) ? Math.max(0, t.gain) : 1;
    const p = chs === 2 && Number.isFinite(t.pan) ? Math.max(-1, Math.min(1, t.pan)) : 0;
    return g * (ch === 0 ? (p > 0 ? 1 - p : 1) : (p < 0 ? 1 + p : 1));
  }

  /** How many samples the mix lasts: the base sound, or the end of the furthest heard track. */
  function mixLength(base, tracks) {
    let n = base[0]?.length ?? 0;
    for (const t of audible(tracks)) n = Math.max(n, Math.max(0, t.at) + (t.samples[0]?.length ?? 0));
    return n;
  }

  /**
   * The mix of samples [from, to) as new channels (the base's channel count), clipped at full scale. This is the
   * block an AudioWorklet renders at a time; mixTracks is the whole length.
   */
  function mixRange(base, tracks, from, to) {
    const live = audible(tracks);
    const len = Math.max(0, to - from);
    return base.map((c, ch) => {
      const out = new Float32Array(len);
      for (let j = 0; j < len; j++) out[j] = c[from + j] ?? 0;
      for (const t of live) {
        const x = t.samples[Math.min(ch, t.samples.length - 1)];
        if (!x) continue;
        const k = trackGain(t, ch, base.length), at = Math.max(0, t.at);
        const a = Math.max(from, at), b = Math.min(to, at + x.length);
        for (let i = a; i < b; i++) out[i - from] += x[i - at] * k;
      }
      for (let j = 0; j < len; j++) out[j] = Math.max(-1, Math.min(1, out[j]));
      return out;
    });
  }

  /** The whole mix; with no heard track it is the base itself (not a copy), as the editor expects. */
  function mixTracks(base, tracks) {
    if (!audible(tracks).length) return base;
    return mixRange(base, tracks, 0, mixLength(base, tracks));
  }

  globalThis.KMixer = { audible, trackGain, mixLength, mixRange, mixTracks };
})();
