// The sound editor's multitrack mixer, as pure functions on sample arrays (no audio device, no clock), so the same
// code can run on the page, in an AudioWorklet block by block, or in a test.
//
// A track is { samples: Float32Array[], at, gain?, muted?, solo?, pan? }: its samples start `at` samples into the
// sound, at `gain` (1 = as recorded), and `pan` (-1 left … 1 right, 0 = untouched) moves it between two channels like
// a balance knob (the far side is turned down; the near side never gets louder, so a pan cannot clip on its own).
// "Solo" (Audition, Audacity): while any track is soloed, only the soloed tracks are heard with the base sound.
// The master bus (Audition's Mixer master, Reaper's master fader): `master` is one volume for the whole mix, applied after
// the tracks are added and before the clip, so turning it down removes a clip that came from many tracks adding up.
// The master limiter (Audition's Hard Limiter, Reaper's ReaLimit) sits after the master volume: where the sum would pass
// the ceiling it turns the whole mix down just enough and lets go slowly, so loud tracks no longer clip. The player and
// the export call the same functions on the same samples, so what you hear is what you export.
// Automation (Audition's and Reaper's envelopes): a track may carry `auto: { vol?: Point[], pan?: Point[] }`, breakpoints
// { t, v, e? } with `t` in samples from the START of the track (so the curve moves with the track), `v` the volume (a
// factor, 1 = the track's own level; it multiplies `gain`) or the balance (-1 … 1; it replaces `pan` while it has points),
// and `e` "ease" (a smooth S) or "lin" (straight, the default) for the stretch up to the next point. Before the first
// point and after the last the value is held. The same code runs on the page, in the AudioWorklet and in the export.
(function () {
  "use strict";

  /** The tracks that are heard: not muted, and (when any is soloed) only the soloed ones. */
  function audible(tracks) {
    const live = tracks.filter((t) => !t.muted);
    return live.some((t) => t.solo) ? live.filter((t) => t.solo) : live;
  }

  /** The factor of balance `p` (-1 … 1) on output channel `ch` of `chs` (stereo only): the far side is turned down. */
  function panGain(p, ch, chs) {
    const q = chs === 2 && Number.isFinite(p) ? Math.max(-1, Math.min(1, p)) : 0;
    return ch === 0 ? (q > 0 ? 1 - q : 1) : (q < 0 ? 1 + q : 1);
  }

  /** The gain of one track on output channel `ch` of `chs`: its volume times its balance (stereo output only). */
  function trackGain(t, ch, chs) {
    const g = Number.isFinite(t.gain) ? Math.max(0, t.gain) : 1;
    return g * panGain(t.pan, ch, chs);
  }

  /** A segment's shape: x (0 … 1) straight, or smoothed (a gentle S) when `e` is "ease". */
  function easeT(e, x) { return e === "ease" ? x * x * (3 - 2 * x) : x; }

  /**
   * Fills `out[0 … n)` with an automation curve at samples from, from + 1 … (track time), held before the first point
   * and after the last; `dflt` when there are no points. The points are sorted by `t`. One pass: the segment only moves
   * forward, so a block costs n steps, not n searches.
   */
  function fillCurve(points, from, n, out, dflt) {
    const m = points ? points.length : 0;
    if (!m) { for (let i = 0; i < n; i++) out[i] = dflt; return out; }
    let k = -1;
    for (let i = 0; i < n; i++) {
      const pos = from + i;
      while (k + 1 < m && points[k + 1].t <= pos) k++;
      if (k < 0) out[i] = points[0].v;
      else if (k === m - 1) out[i] = points[k].v;
      else {
        const a = points[k], b = points[k + 1];
        out[i] = a.v + (b.v - a.v) * easeT(a.e, (pos - a.t) / (b.t - a.t));
      }
    }
    return out;
  }

  /**
   * What a track's automation gives over the stretch [from, to) of the mix: `a`, `b` (where the track sounds inside it)
   * and the per-sample `vol` (factor) and `pan` (balance) curves from a to b, each null when the track has none.
   */
  function trackLane(t, from, to) {
    const at = Math.max(0, t.at), a = Math.max(from, at), b = Math.min(to, at + (t.samples[0] ? t.samples[0].length : 0));
    const A = t.auto, n = Math.max(0, b - a);
    const vol = A && A.vol && A.vol.length && n ? fillCurve(A.vol, a - at, n, new Float32Array(n), 1) : null;
    const pan = A && A.pan && A.pan.length && n ? fillCurve(A.pan, a - at, n, new Float32Array(n), 0) : null;
    return { a, b, vol, pan };
  }

  /** The most a track can be turned up or sideways (for the meters): its gain, its balance, and the top of its volume curve. */
  function gainBound(t, ch, chs) {
    const g = Number.isFinite(t.gain) ? Math.max(0, t.gain) : 1;
    const A = t.auto;
    let top = 1;
    if (A && A.vol && A.vol.length) { top = 0; for (const p of A.vol) top = Math.max(top, p.v); }
    return g * top * (A && A.pan && A.pan.length ? 1 : panGain(t.pan, ch, chs));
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
  function mixRange(base, tracks, from, to, master = 1, clip = true, limiter = null) {
    const live = audible(tracks);
    const len = Math.max(0, to - from);
    const m = Number.isFinite(master) ? Math.max(0, master) : 1;
    const lanes = live.map((t) => trackLane(t, from, to)); // the automation curves, once per block (not per channel)
    const mv = limiter && limiter.volCurve ? limiter.volCurve(from, len) : null; // the master volume's lane, if any
    const outs = base.map((c, ch) => {
      const out = new Float32Array(len);
      for (let j = 0; j < len; j++) out[j] = c[from + j] ?? 0;
      live.forEach((t, ti) => {
        const x = t.samples[Math.min(ch, t.samples.length - 1)];
        if (!x) return;
        const k = trackGain(t, ch, base.length), at = Math.max(0, t.at), ln = lanes[ti];
        const a = Math.max(from, at), b = Math.min(to, at + x.length);
        if (!ln.vol && !ln.pan) { for (let i = a; i < b; i++) out[i - from] += x[i - at] * k; return; }
        const g = Number.isFinite(t.gain) ? Math.max(0, t.gain) : 1;
        for (let i = a; i < b; i++) {
          const v = ln.vol ? ln.vol[i - a] : 1, p = ln.pan ? panGain(ln.pan[i - a], ch, base.length) : panGain(t.pan, ch, base.length);
          out[i - from] += x[i - at] * g * v * p;
        }
      });
      for (let j = 0; j < len; j++) out[j] *= mv ? m * mv[j] : m;
      return out;
    });
    if (limiter) limiter.process(outs, from);
    if (clip) for (const out of outs) for (let j = 0; j < len; j++) out[j] = Math.max(-1, Math.min(1, out[j]));
    return outs;
  }

  /**
   * A master limiter. `process(channels)` turns the given channels (same length, changed in place) down so no sample
   * passes the ceiling: one gain for all channels (the stereo image stays), let go over about `releaseMs` after a peak.
   * The gain carries from one call to the next, so feeding blocks in order gives exactly the result of feeding the whole
   * sound at once. `reductionDb()` is the deepest turn-down since it was last read (0 = it did nothing) and starts the
   * next stretch.
   *
   * With `lookaheadMs` 0 the gain is reached in the same sample as the peak, which can sound rough on extreme overs. With
   * a look-ahead (the maths of the Limiter effect below, block by block) the level comes down smoothly BEFORE the peak,
   * and the sound comes out `delay` samples late: feed it that much further than you keep (see `reader`).
   *
   * @param rate - Sample rate in Hz.  @param ceilingDb - The highest level allowed (default -1 dBFS, never above 0).
   * @param releaseMs - How long the gain takes to recover (default 80 ms).
   * @param lookaheadMs - How far ahead it looks (default 0, at most 50 ms).
   * `process(channels, ceilDb?)` may take a per-sample ceiling in dB (an array as long as the block, kept between -24 and 0)
   * that replaces the fixed one, so the ceiling can be automated.
   */
  function makeLimiter(rate, ceilingDb = -1, releaseMs = 80, lookaheadMs = 0) {
    const db = Number.isFinite(ceilingDb) ? Math.min(0, Math.max(-24, ceilingDb)) : -1;
    const ceil = Math.pow(10, db / 20);
    const ms = Number.isFinite(releaseMs) ? Math.max(1, releaseMs) : 80;
    const coef = Math.exp(-1 / (Math.max(1, rate) * ms / 1000));
    const ahead = Number.isFinite(lookaheadMs) ? Math.min(50, Math.max(0, lookaheadMs)) : 0;
    const L = Math.max(1, Math.round((ahead / 1000) * rate)), delay = L - 1; // the window, in samples
    let g = 1, low = 1, seen = 0, sum = L, held = null; // `held`: the last `delay` samples of each channel
    const mins = new Float64Array(L).fill(1); // the last L window minima; `sum` is their total
    const qv = new Float64Array(L), qi = new Float64Array(L); // a monotonic queue (ring) for the sliding minimum
    let head = 0, size = 0;
    /** Takes the gain the newest sample needs and gives the smoothed gain for the sample `delay` behind it. */
    function smooth(need) {
      while (size && qv[(head + size - 1) % L] >= need) size--;
      if (size && qi[head] <= seen - L) { head = (head + 1) % L; size--; }
      qv[(head + size) % L] = need; qi[(head + size) % L] = seen; size++;
      const k = seen % L;
      sum += qv[head] - mins[k]; mins[k] = qv[head];
      // Added up again once per window, so the running total cannot drift.
      if (k === L - 1) { sum = 0; for (let j = 0; j < L; j++) sum += mins[j]; }
      return sum / L;
    }
    return {
      delay,
      process(chs, ceilDb) {
        const n = chs[0]?.length ?? 0, cd = ceilDb && ceilDb.length >= n ? ceilDb : null;
        if (delay && !held) held = chs.map(() => new Float32Array(delay));
        for (let i = 0; i < n; i++) {
          let peak = 0;
          for (let c = 0; c < chs.length; c++) { const a = chs[c][i] < 0 ? -chs[c][i] : chs[c][i]; if (a > peak) peak = a; }
          const top = cd ? Math.pow(10, Math.min(0, Math.max(-24, cd[i])) / 20) : ceil;
          let need = peak > top ? top / peak : 1;
          if (delay) {
            need = smooth(need);
            const k = seen % delay;
            for (let c = 0; c < chs.length; c++) { const x = chs[c][i]; chs[c][i] = held[c][k]; held[c][k] = x; }
          }
          seen++;
          if (seen <= delay) continue; // what comes out now is from before the start
          g = Math.min(need, 1 - (1 - g) * coef);
          if (g < low) low = g;
          if (g < 1) for (let c = 0; c < chs.length; c++) chs[c][i] *= g;
        }
      },
      reductionDb() { const r = low < 1e-6 ? -120 : 20 * Math.log10(low); low = g; return Math.min(0, r); },
    };
  }

  /** The points of a bus lane, or null when it has none (a missing or empty list). */
  function lane(auto, k) { return auto && Array.isArray(auto[k]) && auto[k].length ? auto[k] : null; }

  /**
   * The master bus after the track sum, from the settings `spec` ({ rate, limiter?, ceilingDb?, releaseMs?, lookaheadMs?, width?,
   * chorus?, auto? }): chorus (a delayed copy swaying about 20 ms, mixed in by `chorus` 0 … 1, a quarter turn later on the second
   * channel), stereo width (mid/side, the side times `width`, two channels only) and the limiter (on unless `limiter` is
   * false, or when a ceiling lane has points; it looks `lookaheadMs` ahead, 5 by default, so the bus output is `delay` samples late). `auto` holds the lanes `master`, `ceiling`, `width`, `chorus` (see the
   * header). `volCurve(from, n)` is the master-volume lane over a block (null with no lane), `process(channels, from)` runs
   * chorus, width and limiter in place for the block starting at mix sample `from`, `reductionDb()` is the limiter's.
   * The chorus keeps a delay line, so blocks must be fed in order (as the limiter already needs).
   */
  function makeBus(spec) {
    const rate = Math.max(1, spec.rate), A = spec.auto || {};
    const lim = spec.limiter !== false || lane(A, "ceiling") ? makeLimiter(rate, spec.ceilingDb, spec.releaseMs, spec.lookaheadMs ?? 5) : null;
    const num = (x, d, lo, hi) => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
    const width = num(spec.width, 1, 0, 2), mixStatic = num(spec.chorus, 0, 0, 1);
    const size = Math.ceil(0.04 * rate) + 4;
    let delays = null, wr = 0;
    const curve = (k, from, n, dflt) => { const p = lane(A, k); return p ? fillCurve(p, from, n, new Float32Array(n), dflt) : null; };
    return {
      delay: lim ? lim.delay : 0,
      volCurve(from, n) { return curve("master", from, n, 1); },
      process(chs, from = 0) {
        const n = chs[0]?.length ?? 0;
        const cm = curve("chorus", from, n, mixStatic);
        if (cm || mixStatic > 0) {
          if (!delays) delays = chs.map(() => new Float32Array(size));
          const base = 0.02 * rate, depth = 0.004 * rate;
          for (let i = 0; i < n; i++) {
            const mix = Math.min(1, Math.max(0, cm ? cm[i] : mixStatic));
            for (let c = 0; c < chs.length; c++) {
              const buf = delays[c], x = chs[c][i];
              buf[(wr + i) % size] = x;
              const pos = (wr + i) % size + size - (base + depth * Math.sin((2 * Math.PI * 0.8 * (from + i)) / rate + (c % 4) * (Math.PI / 2)));
              const k = Math.floor(pos), f = pos - k, y0 = buf[k % size], y1 = buf[(k + 1) % size];
              chs[c][i] = x * (1 - mix * 0.5) + (y0 + (y1 - y0) * f) * mix * 0.7;
            }
          }
        }
        wr = (wr + n) % size;
        const cw = curve("width", from, n, width);
        if (chs.length === 2 && (cw || width !== 1)) {
          const l = chs[0], r = chs[1];
          for (let i = 0; i < n; i++) {
            const k = Math.min(2, Math.max(0, cw ? cw[i] : width)), mid = (l[i] + r[i]) / 2, side = ((l[i] - r[i]) / 2) * k;
            l[i] = mid + side; r[i] = mid - side;
          }
        }
        if (lim) lim.process(chs, curve("ceiling", from, n, Number.isFinite(spec.ceilingDb) ? spec.ceilingDb : -1));
      },
      reductionDb() { return lim ? lim.reductionDb() : 0; },
    };
  }

  /** The master bus for the settings `limit` ({ rate, … }, see makeBus), or null when there are none. */
  function limiterFor(limit) { return limit && limit.rate > 0 ? makeBus(limit) : null; }

  /**
   * The mix of samples [from, to) through the master bus `bus`, block by block in order: `render(n)` gives the next n
   * samples (fewer at the end, null once finished). It reads the bus's look-ahead further than it hands out, so what it
   * gives is aligned with the sound (no added delay). The player, the meter and the export all read through this.
   */
  function reader(base, tracks, from, to, master, bus, clip = true) {
    const delay = bus ? bus.delay : 0;
    let pos = from, fed = from, primed = !delay; // `pos`: the next sample handed out, `fed`: the next one fed to the bus
    return {
      get pos() { return pos; },
      render(n) {
        if (pos >= to) return null;
        if (!primed) { mixRange(base, tracks, fed, fed + delay, master, false, bus); fed += delay; primed = true; }
        const len = Math.min(n, to - pos);
        const out = mixRange(base, tracks, fed, fed + len, master, clip, bus);
        fed += len; pos += len;
        return out;
      },
    };
  }

  /** The whole mix (`limit` = { rate, ceilingDb?, releaseMs? } turns the master limiter on); with no heard track, the master at 1 and no limiter it is the base itself (not a copy), as the editor expects. */
  function mixTracks(base, tracks, master = 1, limit = null) {
    if (!audible(tracks).length && master === 1 && !limit) return base;
    const n = mixLength(base, tracks);
    return reader(base, tracks, 0, n, master, limiterFor(limit)).render(n) ?? base.map(() => new Float32Array(0));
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
   * @param limit - The master limiter's settings (see mixTracks), or null; then `peak` is after the limiter and `grDb` the deepest turn-down.
   * @param onBlock - Optional `(channels) => void`, called with each block of the mix in order (the loudness meter's `push`, loudness.js).
   */
  function meterMix(base, tracks, master = 1, ceilingDb = -1, limit = null, onBlock = null) {
    const n = mixLength(base, tracks), BLOCK = 65536, lim = limiterFor(limit), read = reader(base, tracks, 0, n, master, lim, false);
    let peak = 0, sum = 0, count = 0, over = 0;
    for (let from = 0; from < n; from += BLOCK) {
      const block = read.render(BLOCK);
      if (onBlock) onBlock(block);
      for (const c of block) {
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
    return { peak, rms, over, grDb: lim ? lim.reductionDb() : 0, peakDb: toDb(peak), rmsDb: toDb(rms), fit: peak > ceiling ? Math.min(1, (m * ceiling) / peak) : m };
  }

  /**
   * One level per track, as the track reaches the master (its gain, balance and the master volume, effects already in
   * its samples): `peak`, `peakDb` and `active` (false when it is muted or another track is soloed, so it adds nothing).
   * The array has one entry per track in the same order. `fill` is where the bar stands, 0 (-60 dB or less) to 1 (0 dB
   * or more), and `hot` marks a track whose own peak passes full scale. One pass over each track; no copy of the sound.
   *
   * @param base - The sound's channels (only its channel count is used).  @param tracks - The tracks.  @param master - The master volume (default 1).
   */
  function meterTracks(base, tracks, master = 1, limit = null) {
    const live = new Set(audible(tracks)), chs = base.length || 1;
    const m = Number.isFinite(master) ? Math.max(0, master) : 1;
    // The bus's volume lane changes the level over time, so each stretch of a track is scaled by the lane there.
    const bus = limit && limit.auto && limit.auto.master ? limiterFor({ rate: limit.rate, limiter: false, auto: { master: limit.auto.master } }) : null;
    return tracks.map((t) => {
      if (!live.has(t)) return { peak: 0, peakDb: -120, active: false, fill: 0, hot: false };
      let peak = 0;
      for (let ch = 0; ch < chs; ch++) {
        const x = t.samples[Math.min(ch, t.samples.length - 1)];
        if (!x) continue;
        let top = 0;
        const at = Math.max(0, t.at || 0);
        for (let from = 0; from < x.length; from += 65536) {
          const end = Math.min(x.length, from + 65536), vol = bus && bus.volCurve(at + from, end - from);
          for (let i = from; i < end; i++) { const a = (x[i] < 0 ? -x[i] : x[i]) * (vol ? vol[i - from] : 1); if (a > top) top = a; }
        }
        peak = Math.max(peak, top * gainBound(t, ch, chs) * m);
      }
      const peakDb = toDb(peak);
      return { peak, peakDb, active: true, fill: Math.max(0, Math.min(1, (peakDb + 60) / 60)), hot: peak > 1 };
    });
  }

  /**
   * The level each track gives the mix in samples [from, to), for the lane meters while the sound plays: one linear peak per
   * track in the same order, through the same maths as the mix (gain, balance, the track's automation, the master volume
   * and its lane from `limit.auto`; not the bus effects or the limiter, which work on the sum). 0 for a muted or
   * unsoloed track and for one with no sound in that stretch.
   */
  function trackLevelsAt(base, tracks, from, to, master = 1, limit = null) {
    const live = new Set(audible(tracks)), silent = (base.length ? base : [null]).map(() => new Float32Array(0));
    const volLane = limit && limit.auto && limit.auto.master;
    return tracks.map((t) => {
      if (!live.has(t) || Math.max(0, t.at) >= to || Math.max(0, t.at) + (t.samples[0]?.length ?? 0) <= from) return 0;
      const vol = volLane ? limiterFor({ rate: limit.rate, limiter: false, auto: { master: volLane } }) : null;
      return blockLevel(mixRange(silent, [{ ...t, muted: false, solo: false }], from, to, master, false, vol)).peak;
    });
  }

  /**
   * The level of one block, for a live meter: `peak` (largest sample over all channels), `sumSq` and `n` (add these up
   * over several blocks, then rms = sqrt(sumSq / n)). The AudioWorklet and the page's fallback both use it.
   */
  function blockLevel(chs) {
    let peak = 0, sumSq = 0, n = 0;
    for (const c of chs) for (let i = 0; i < c.length; i++) { const a = c[i] < 0 ? -c[i] : c[i]; if (a > peak) peak = a; sumSq += a * a; n++; }
    return { peak, sumSq, n };
  }

  /**
   * A meter bar's movement: it rises to a new level at once and falls at `dbPerSec` (20 by default), like a real peak
   * meter, so a short peak stays readable for a moment. All values in dB; `dtSec` is the time since the last reading.
   */
  function meterFall(prevDb, newDb, dtSec, dbPerSec = 20) {
    return newDb >= prevDb ? newDb : Math.max(newDb, prevDb - dbPerSec * Math.max(0, dtSec));
  }

  /** Where a meter bar stands: 0 at -60 dB or less, 1 at 0 dB or more. */
  const meterFill = (db) => Math.max(0, Math.min(1, (db + 60) / 60));

  /**
   * A block-by-block reader of the mix of samples [from, to): `render(n)` gives the next n samples (fewer at the end,
   * null once finished) from exactly the same maths as mixRange (and the same limiter as the export when `limit` is
   * given). The AudioWorklet runs this, a test can too. `reductionDb()` is the limiter's deepest turn-down since the last read.
   */
  function player(base, tracks, from, to, master = 1, limit = null) {
    const live = audible(tracks), lim = limiterFor(limit);
    const read = reader(base, live, Math.max(0, from), to, master, lim);
    return {
      get pos() { return read.pos; },
      reductionDb() { return lim ? lim.reductionDb() : 0; },
      render(n) { return read.render(n); },
    };
  }

  /** Name the worklet processor is registered under. */
  const WORKLET_NAME = "kesher-mixer";

  /**
   * The source of an AudioWorklet module that mixes live: the very functions above (copied by their source, so the
   * worklet cannot drift from them) plus a processor fed through processorOptions { base, tracks, from, to, master, limit }. Every
   * ~1024 samples it posts { level: { peak, rms, grDb } } for the live meter, and { ended: true } when the mix is over and stops on { stop: true }. Load it from a Blob URL (nothing to fetch, so it
   * also works inside the plugin page); if that is refused, the page plays through a buffer instead.
   */
  function workletSource() {
    return [audible, panGain, trackGain, easeT, fillCurve, trackLane, makeLimiter, lane, makeBus, limiterFor, mixRange, reader, blockLevel, player].map(String).join("\n") + `
registerProcessor(${JSON.stringify(WORKLET_NAME)}, class extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const { base, tracks, from, to, master, limit } = o.processorOptions;
    this.p = player(base, tracks, from, to, master, limit);
    this.on = true;
    this.pk = 0; this.sq = 0; this.cnt = 0;
    this.port.onmessage = (e) => { if (e.data?.stop) this.on = false; };
  }
  process(_in, outputs) {
    const out = outputs[0], blk = this.on ? this.p.render(out[0].length) : null;
    if (!blk) { this.port.postMessage({ ended: true }); return false; }
    out.forEach((c, ch) => c.set(blk[Math.min(ch, blk.length - 1)]));
    const l = blockLevel(blk);
    this.pk = Math.max(this.pk, l.peak); this.sq += l.sumSq; this.cnt += l.n;
    if (this.cnt >= 1024 * blk.length) {
      this.port.postMessage({ level: { peak: this.pk, rms: Math.sqrt(this.sq / this.cnt), grDb: this.p.reductionDb() } });
      this.pk = 0; this.sq = 0; this.cnt = 0;
    }
    return true;
  }
});`;
  }

  globalThis.KMixer = { audible, panGain, trackGain, easeT, fillCurve, trackLane, gainBound, mixLength, mixRange, reader, mixTracks, meterMix, meterTracks, trackLevelsAt, toDb, makeLimiter, makeBus, limiterFor, blockLevel, meterFall, meterFill, player, workletSource, WORKLET_NAME };
})();
