// The video editor's timeline helpers, as pure functions (no page, no clock): markers, snapping a moment to the nearest
// edge, and cutting a range of the edit out with the gap closed (Ripple Delete). packages/core/src/video-timeline.ts holds
// the export side's copy (a test keeps the two the same). Times are seconds of the edit as played.
(function () {
  "use strict";

  const MAX_MARKERS = 200;
  const MAX_LABEL = 40;
  const SAME = 0.1;
  const MIN_SOURCE = 0.1;
  const round3 = (x) => Math.round(x * 1000) / 1000;
  const played = (c) => (c.to - c.from) / (c.speed ?? 1);
  const CURVES = ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"];

  /** Safe markers { t, label } from anything saved: finite times, names cut, sorted, near twins merged, at most 200. */
  function cleanMarkers(given) {
    if (!Array.isArray(given)) return [];
    const out = [];
    for (const g of given.slice(0, MAX_MARKERS * 2)) {
      const t = g?.t;
      if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 86_400) continue;
      out.push({ t: round3(t), label: typeof g.label === "string" ? g.label.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL) : "" });
    }
    out.sort((a, b) => a.t - b.t);
    const merged = [];
    for (const m of out) {
      if (merged.length && m.t - merged[merged.length - 1].t < SAME) merged[merged.length - 1] = m;
      else merged.push(m);
    }
    return merged.slice(0, MAX_MARKERS);
  }

  /** The markers with one at `t` (one within 0.1 s is replaced). */
  function addMarker(markers, t, label = "") {
    return cleanMarkers([...markers.filter((m) => Math.abs(m.t - t) >= SAME), { t, label }]);
  }

  /** The marker at `t` (within 0.1 s), or undefined. */
  const markerNear = (markers, t) => markers.find((m) => Math.abs(m.t - t) < SAME);

  /** The markers with the name of the one at `t` changed (trimmed, cut to 40 characters; empty clears it); no marker there: as it was. */
  function renameMarker(markers, t, label) {
    const at = markerNear(markers, t);
    return at ? cleanMarkers(markers.map((m) => (m === at ? { t: m.t, label } : m))) : [...markers];
  }

  /** The next (dir 1) or previous (-1) marker's time from `t`, or undefined. */
  function stepMarker(markers, t, dir) {
    const eps = 0.02;
    return dir > 0 ? markers.find((m) => m.t > t + eps)?.t : [...markers].reverse().find((m) => m.t < t - eps)?.t;
  }

  /** `t` snapped to the nearest point within `within` seconds: { t, to } (`to` only when it stuck). */
  function snap(t, points, within) {
    let best;
    for (const p of points) if (Number.isFinite(p) && Math.abs(p - t) <= within && (best === undefined || Math.abs(p - t) < Math.abs(best - t))) best = p;
    return best === undefined ? { t } : { t: best, to: best };
  }

  /** The edit's length. */
  const editLength = (clips) => clips.reduce((t, c) => t + played(c), 0);

  /** Where each clip ends (and 0): the points a drag sticks to. */
  function edgeTimes(clips) {
    const out = [0];
    let at = 0;
    for (const c of clips) { at += played(c); out.push(round3(at)); }
    return out;
  }

  /**
   * The clips with the edit's range a..b cut out and the gap closed. Clips inside go, clips it touches are shortened, one that
   * holds the whole range is split in two; keyframe curves follow (`slice(keys, a, b)` is keyframes.js's); the way in stays
   * only on a clip not cut at its start; a piece under 0.1 s of the source is dropped. { clips, removed }.
   */
  function rippleDelete(clips, a, b, newId, slice) {
    const lo = Math.min(a, b), hi = Math.max(a, b), total = editLength(clips);
    if (!(hi - lo > 0.001) || hi <= 0 || lo >= total) return { clips: [...clips], removed: 0 };
    const out = [];
    let at = 0;
    for (const c of clips) {
      const len = played(c), speed = c.speed ?? 1, start = at, end = at + len;
      at = end;
      if (hi <= start || lo >= end) { out.push(c); continue; }
      const head = lo > start ? lo - start : 0, tail = hi < end ? end - hi : 0;
      const piece = (from, to, ta, tb, cutStart) => {
        if (to - from < MIN_SOURCE - 1e-9) return undefined;
        const p = { ...c, from: round3(from), to: round3(to) };
        if (cutStart) delete p.into;
        for (const k of CURVES) if (c[k]?.length) p[k] = slice(c[k], ta, tb, 1);
        if (newId && c.id !== undefined && out.some((o) => o.id === c.id)) p.id = newId();
        return p;
      };
      const h = head > 0 ? piece(c.from, c.from + head * speed, 0, head, false) : undefined;
      if (h) out.push(h);
      const t = tail > 0 ? piece(c.to - tail * speed, c.to, len - tail, len, true) : undefined;
      if (t) out.push(t);
    }
    if (!out.length) return { clips: [...clips], removed: 0 };
    return { clips: out, removed: round3(total - editLength(out)) };
  }

  /** A copy of a clip with its edges moved by `dFrom` and `dTo` source seconds, its curves cut (or held) to follow. */
  function trimmed(c, dFrom, dTo, slice) {
    const speed = c.speed ?? 1, len = played(c);
    const p = { ...c, from: round3(c.from + dFrom), to: round3(c.to + dTo) };
    const a = dFrom / speed, b = len + dTo / speed;
    for (const k of CURVES) if (c[k]?.length) p[k] = slice(c[k], a, b, 1);
    return p;
  }

  /**
   * Drags one edge of clip `i` ("start" or "end") by `dt` seconds as played (ripple trim): the clips after it follow, a clip
   * keeps at least 0.1 s of its source and stays inside the file (0 to `sourceLen`, Infinity for a picture), its curves are
   * cut or held. { clips, moved } with `moved` the seconds the edge really moved.
   */
  function trimEdge(clips, i, edge, dt, sourceLen, slice) {
    const c = clips[i];
    if (!c || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
    const speed = c.speed ?? 1;
    const d = edge === "start"
      ? Math.min(c.to - MIN_SOURCE - c.from, Math.max(-c.from, dt * speed))
      : Math.max(c.from + MIN_SOURCE - c.to, Math.min(sourceLen - c.to, dt * speed));
    if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
    const out = clips.map((x, j) => (j === i ? trimmed(x, edge === "start" ? d : 0, edge === "end" ? d : 0, slice) : x));
    return { clips: out, moved: round3(d / speed) };
  }

  /** Drags the cut between clips `i` and `i + 1` by `dt` seconds as played (rolling edit): the edit's length stays. `lens` are the two files' lengths. */
  function rollEdge(clips, i, dt, lens, slice) {
    const a = clips[i], b = clips[i + 1];
    if (!a || !b || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
    const ka = a.speed ?? 1, kb = b.speed ?? 1;
    const lo = Math.max((a.from + MIN_SOURCE - a.to) / ka, -b.from / kb);
    const hi = Math.min((lens[0] - a.to) / ka, (b.to - MIN_SOURCE - b.from) / kb);
    const d = lo > hi ? 0 : Math.min(hi, Math.max(lo, dt));
    if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
    const out = clips.map((x, j) => (j === i ? trimmed(x, 0, d * ka, slice) : j === i + 1 ? trimmed(x, d * kb, 0, slice) : x));
    return { clips: out, moved: round3(d) };
  }

  /** Slip: clip `i` keeps its place and length but shows another part of its file, `dt` seconds as played later (limits 0 to `sourceLen`). { clips, moved }. */
  function slipClip(clips, i, dt, sourceLen) {
    const c = clips[i];
    if (!c || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
    const speed = c.speed ?? 1;
    const d = Math.min(sourceLen - c.to, Math.max(-c.from, dt * speed));
    if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
    const out = clips.map((x, j) => (j === i ? { ...x, from: round3(x.from + d), to: round3(x.to + d) } : x));
    return { clips: out, moved: round3(d / speed) };
  }

  /** Slide: clip `i` moves `dt` seconds as played; the previous clip's end and the next clip's start trim to match (no gap, same edit length). `lens` are those two files' lengths. */
  function slideClip(clips, i, dt, lens, slice) {
    const a = clips[i - 1], b = clips[i + 1];
    if (!clips[i] || !a || !b || !Number.isFinite(dt)) return { clips: [...clips], moved: 0 };
    const ka = a.speed ?? 1, kb = b.speed ?? 1;
    const lo = Math.max((a.from + MIN_SOURCE - a.to) / ka, -b.from / kb);
    const hi = Math.min((lens[0] - a.to) / ka, (b.to - MIN_SOURCE - b.from) / kb);
    const d = lo > hi ? 0 : Math.min(hi, Math.max(lo, dt));
    if (Math.abs(d) < 0.0005) return { clips: [...clips], moved: 0 };
    const out = clips.map((x, j) => (j === i - 1 ? trimmed(x, 0, d * ka, slice) : j === i + 1 ? trimmed(x, d * kb, 0, slice) : x));
    return { clips: out, moved: round3(d) };
  }

  /** Where a moment of the edit lands after a change `ch` ({ kind: "gap", lo, hi } = a range was cut out, { kind: "open", at, by } = seconds were added): a moment inside a cut goes to where it closes, one at or after an opening moves on (an end exactly at the opening stays). */
  function mapTime(t, ch, isEnd = false) {
    if (ch.kind === "gap") {
      const lo = Math.min(ch.lo, ch.hi), hi = Math.max(ch.lo, ch.hi);
      return round3(Math.max(0, t <= lo ? t : t < hi ? lo : t - (hi - lo)));
    }
    return round3(Math.max(0, (isEnd ? t > ch.at : t >= ch.at) ? t + ch.by : t));
  }

  /** The change a ripple trim makes: the clip that ended at `clipEnd` is `delta` seconds longer (or shorter) and everything after follows. Undefined when nothing moved. */
  function trimChange(clipEnd, delta) {
    if (!Number.isFinite(clipEnd) || !Number.isFinite(delta) || Math.abs(delta) < 0.0005) return undefined;
    return delta < 0 ? { kind: "gap", lo: clipEnd + delta, hi: clipEnd } : { kind: "open", at: clipEnd, by: delta };
  }

  /** Spans { start, end } moved along with a change; a span wholly inside a cut (or shorter than `minLen` after it) becomes null. */
  function moveSpans(spans, ch, minLen = 0.05) {
    return spans.map((s) => {
      const start = mapTime(s.start, ch), end = mapTime(s.end, ch, true);
      return end - start < minLen ? null : { ...s, start, end };
    });
  }

  /** Markers moved along with a change; one inside a cut range is dropped. */
  function moveMarkers(markers, ch) {
    const lo = ch.kind === "gap" ? Math.min(ch.lo, ch.hi) : 0, hi = ch.kind === "gap" ? Math.max(ch.lo, ch.hi) : 0;
    return cleanMarkers(markers.filter((m) => ch.kind !== "gap" || m.t <= lo || m.t >= hi).map((m) => ({ t: mapTime(m.t, ch), label: m.label })));
  }

  /** Where `rel` seconds of the music as heard is in its file, given the stretches cut out of it ([from, to] in file seconds, in order). */
  function musicSource(cuts, rel) {
    let s = rel;
    for (const [a, b] of cuts ?? []) if (s >= a) s += b - a;
    return round3(s);
  }

  /** How many seconds of a file `duration` long are left after the cuts. */
  const musicLength = (cuts, duration) => round3((cuts ?? []).reduce((n, [a, b]) => n - Math.max(0, Math.min(b, duration) - a), duration));

  /** The cuts after the edit's range lo..hi is deleted under music that starts at `start`: what sounded in the range goes too. */
  function cutMusic(cuts, start, duration, lo, hi) {
    const from = Math.max(lo, start) - start, to = hi - start;
    const old = cuts ?? [];
    if (!(to - from > 0.001)) return [...old];
    const a = musicSource(old, from), b = Math.min(duration, musicSource(old, to));
    if (!(b - a > 0.001)) return [...old];
    const out = [];
    for (const [x, y] of [...old, [a, b]].sort((p, q) => p[0] - q[0])) {
      const last = out[out.length - 1];
      if (last && x <= last[1] + 0.001) last[1] = Math.max(last[1], y);
      else out.push([x, y]);
    }
    return out;
  }

  /** A dragged clip's length now and how much it changed, one decimal. */
  function trimReadout(was, now) {
    const d = Math.round((now - was) * 10) / 10;
    return { len: now.toFixed(1), delta: d === 0 ? "0.0" : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}` };
  }

  /** Steps a ruler may use (seconds) and how each splits into minor ticks, largest split first; frame steps are added per frame rate. */
  const RULER_STEPS = [[1, [5, 2]], [2, [2]], [5, [5]], [10, [5, 2]], [15, [3]], [30, [3]], [60, [6, 2]], [120, [2]], [300, [5]], [600, [5, 2]], [900, [3]], [1800, [3]], [3600, [6, 2]], [7200, [2]]];

  /** A ruler label: frames below one second's step ("3s12f"), else m:ss or h:mm:ss. */
  function rulerLabel(t, step, fps) {
    const nominal = Math.max(1, Math.round(fps)), f = Math.round(t * fps);
    if (step < 1) {
      const s = Math.floor(f / nominal), ff = f % nominal;
      return ff === 0 ? `${s}s` : `${s}s${ff}f`;
    }
    const total = Math.round(t), h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
    const two = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
  }

  /**
   * Ruler ticks for the seconds start..end shown at `pps` pixels per second and `fps` frames a second: frames at deep zoom,
   * then seconds, then minutes. Labelled (major) ticks are never closer than `minGap` pixels nor than their widest label
   * (6 px a character), minor ticks never closer than `minMinor` pixels. A tick's place is (t - start) * pps.
   */
  function rulerTicks(pps, start, end, fps, minGap = 64, minMinor = 8) {
    const out = { step: 0, major: [], minor: [] };
    if (!(pps > 0) || !(end > start) || !(fps > 0) || !Number.isFinite(start + end)) return out;
    const nominal = Math.max(1, Math.round(fps));
    const cands = [];
    for (const k of [1, 2, 5, 10]) if (k < nominal) cands.push({ step: k / fps, divs: k === 1 ? [] : k === 2 ? [2] : k === 5 ? [5] : [5, 2] });
    for (const [s, d] of RULER_STEPS) cands.push({ step: s, divs: d });
    const ticksFor = (step) => {
      const list = [];
      for (let i = Math.ceil(start / step - 1e-9), last = Math.floor(end / step + 1e-9); i <= last && list.length < 2000; i++) {
        const t = Math.round(i * step * 1e6) / 1e6;
        list.push({ t, label: rulerLabel(t, step, fps) });
      }
      return list;
    };
    let pick = cands[cands.length - 1];
    for (const c of cands) {
      const need = Math.max(minGap, 6 * Math.max(...ticksFor(c.step).map((k) => k.label.length), 1) + 8);
      if (c.step * pps >= need) { pick = c; break; }
    }
    out.step = pick.step;
    out.major = ticksFor(pick.step);
    const div = pick.divs.find((d) => pick.step / d * pps >= minMinor);
    if (div) {
      const ms = pick.step / div;
      for (let j = Math.ceil(start / ms - 1e-9), last = Math.floor(end / ms + 1e-9); j <= last && out.minor.length < 8000; j++) {
        if (j % div !== 0) out.minor.push(Math.round(j * ms * 1e6) / 1e6);
      }
    }
    return out;
  }

  globalThis.KTimeline = { rulerTicks, MAX_MARKERS, cleanMarkers, addMarker, markerNear, renameMarker, stepMarker, snap, editLength, edgeTimes, rippleDelete, trimEdge, rollEdge, slipClip, slideClip, mapTime, trimChange, moveSpans, moveMarkers, trimReadout, musicSource, musicLength, cutMusic };
})();
