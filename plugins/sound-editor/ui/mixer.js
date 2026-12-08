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

  /**
   * A block-by-block reader of the mix of samples [from, to): `render(n)` gives the next n samples (fewer at the end,
   * null once finished) from exactly the same maths as mixRange. The AudioWorklet runs this, a test can too.
   */
  function player(base, tracks, from, to) {
    const live = audible(tracks);
    let pos = Math.max(0, from);
    return {
      get pos() { return pos; },
      render(n) {
        if (pos >= to) return null;
        const end = Math.min(to, pos + n);
        const out = mixRange(base, live, pos, end);
        pos = end;
        return out;
      },
    };
  }

  /** Name the worklet processor is registered under. */
  const WORKLET_NAME = "kesher-mixer";

  /**
   * The source of an AudioWorklet module that mixes live: the very functions above (copied by their source, so the
   * worklet cannot drift from them) plus a processor fed through processorOptions { base, tracks, from, to }. It posts
   * { ended: true } when the mix is over and stops on { stop: true }. Load it from a Blob URL (nothing to fetch, so it
   * also works inside the plugin page); if that is refused, the page plays through a buffer instead.
   */
  function workletSource() {
    return [audible, trackGain, mixRange, player].map(String).join("\n") + `
registerProcessor(${JSON.stringify(WORKLET_NAME)}, class extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const { base, tracks, from, to } = o.processorOptions;
    this.p = player(base, tracks, from, to);
    this.on = true;
    this.port.onmessage = (e) => { if (e.data?.stop) this.on = false; };
  }
  process(_in, outputs) {
    const out = outputs[0], blk = this.on ? this.p.render(out[0].length) : null;
    if (!blk) { this.port.postMessage({ ended: true }); return false; }
    out.forEach((c, ch) => c.set(blk[Math.min(ch, blk.length - 1)]));
    return true;
  }
});`;
  }

  globalThis.KMixer = { audible, trackGain, mixLength, mixRange, mixTracks, player, workletSource, WORKLET_NAME };
})();
