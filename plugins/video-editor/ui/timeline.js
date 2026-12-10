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
  const CURVES = ["opacity", "scale", "x", "y", "cb", "cc", "cs"];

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

  globalThis.KTimeline = { MAX_MARKERS, cleanMarkers, addMarker, markerNear, renameMarker, stepMarker, snap, editLength, edgeTimes, rippleDelete };
})();
