// The sound editor's multitrack mixer, as pure functions on sample arrays (no audio device, no clock), so the same
// code can run on the page, in an AudioWorklet block by block, or in a test.
//
// A track is { samples: Float32Array[], at, gain?, muted?, solo?, pan? }: its samples start `at` samples into the
// sound, at `gain` (1 = as recorded), and `pan` (-1 left … 1 right, 0 = untouched) moves it between two channels like
// a balance knob (the far side is turned down; the near side never gets louder, so a pan cannot clip on its own).
// "Solo" (Audition, Audacity): while any track is soloed, only the soloed tracks are heard with the base sound.
// The master bus (Audition's Mixer master, Reaper's master fader): `master` is one volume for the whole mix, applied after
// the tracks are added and before the clip, so turning it down removes a clip that came from many tracks adding up.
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
   * The mix of samples [from, to) as new channels (the base's channel count), times `master` (1 = as is), clipped at full
   * scale unless `clip` is false (the meter wants the sum as it really is). This is the block an AudioWorklet renders
   * at a time; mixTracks is the whole length.
   */
  function mixRange(base, tracks, from, to, master = 1, clip = true) {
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
      const m = Number.isFinite(master) ? Math.max(0, master) : 1;
      for (let j = 0; j < len; j++) out[j] = clip ? Math.max(-1, Math.min(1, out[j] * m)) : out[j] * m;
      return out;
    });
  }

  /** The whole mix; with no heard track and the master at 1 it is the base itself (not a copy), as the editor expects. */
  function mixTracks(base, tracks, master = 1) {
    if (!audible(tracks).length && master === 1) return base;
    return mixRange(base, tracks, 0, mixLength(base, tracks), master);
  }

  /** A level as decibels (20 log10), never below -120 so a silent mix is a number, not minus infinity. */
  const toDb = (x) => (x > 1e-6 ? 20 * Math.log10(x) : -120);

  /**
   * What the master bus carries: the loudest sample before the clip (`peak`; above 1 means it clips), the average
   * loudness (`rms`), how many samples clip (`over`), the same in decibels, and `fit`, the master volume that brings
   * the peak down to `ceilingDb` (-1 dBFS by default; 1 when it already fits). It reads the mix block by block, so a
   * long sound needs no second copy in memory.
   *
   * @param base - The sound's channels.  @param tracks - The tracks (gain, pan, mute, solo as for mixRange).
   * @param master - The master volume now (default 1).  @param ceilingDb - Where the loudest sample should end (default -1).
   */
  function meterMix(base, tracks, master = 1, ceilingDb = -1) {
    const n = mixLength(base, tracks), BLOCK = 65536;
    let peak = 0, sum = 0, count = 0, over = 0;
    for (let from = 0; from < n; from += BLOCK) {
      for (const c of mixRange(base, tracks, from, Math.min(n, from + BLOCK), master, false)) {
        for (let i = 0; i < c.length; i++) {
          const a = Math.abs(c[i]);
          if (a > peak) peak = a;
          if (a > 1) over++;
          sum += a * a;
        }
        count += c.length;
      }
    }
    const rms = count ? Math.sqrt(sum / count) : 0, ceiling = Math.pow(10, ceilingDb / 20);
    const m = Number.isFinite(master) && master > 0 ? master : 1;
    return { peak, rms, over, peakDb: toDb(peak), rmsDb: toDb(rms), fit: peak > ceiling ? Math.min(1, (m * ceiling) / peak) : m };
  }

  /**
   * One level per track, as the track reaches the master (its gain, balance and the master volume, effects already in
   * its samples): `peak`, `peakDb` and `active` (false when it is muted or another track is soloed, so it adds nothing).
   * The array has one entry per track in the same order. `fill` is where the bar stands, 0 (-60 dB or less) to 1 (0 dB
   * or more), and `hot` marks a track whose own peak passes full scale. One pass over each track; no copy of the sound.
   *
   * @param base - The sound's channels (only its channel count is used).  @param tracks - The tracks.  @param master - The master volume (default 1).
   */
  function meterTracks(base, tracks, master = 1) {
    const live = new Set(audible(tracks)), chs = base.length || 1;
    const m = Number.isFinite(master) ? Math.max(0, master) : 1;
    return tracks.map((t) => {
      if (!live.has(t)) return { peak: 0, peakDb: -120, active: false, fill: 0, hot: false };
      let peak = 0;
      for (let ch = 0; ch < chs; ch++) {
        const x = t.samples[Math.min(ch, t.samples.length - 1)];
        if (!x) continue;
        let top = 0;
        for (let i = 0; i < x.length; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > top) top = a; }
        peak = Math.max(peak, top * trackGain(t, ch, chs) * m);
      }
      const peakDb = toDb(peak);
      return { peak, peakDb, active: true, fill: Math.max(0, Math.min(1, (peakDb + 60) / 60)), hot: peak > 1 };
    });
  }

  /**
   * A block-by-block reader of the mix of samples [from, to): `render(n)` gives the next n samples (fewer at the end,
   * null once finished) from exactly the same maths as mixRange. The AudioWorklet runs this, a test can too.
   */
  function player(base, tracks, from, to, master = 1) {
    const live = audible(tracks);
    let pos = Math.max(0, from);
    return {
      get pos() { return pos; },
      render(n) {
        if (pos >= to) return null;
        const end = Math.min(to, pos + n);
        const out = mixRange(base, live, pos, end, master);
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
    const { base, tracks, from, to, master } = o.processorOptions;
    this.p = player(base, tracks, from, to, master);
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

  globalThis.KMixer = { audible, trackGain, mixLength, mixRange, mixTracks, meterMix, meterTracks, toDb, player, workletSource, WORKLET_NAME };
})();
