// Keyframes for a text over the video, as pure functions (no page, no clock): its opacity, size and place over time,
// straight lines between keys, like CapCut's and Premiere's text keyframes. packages/core/src/video-textkeys.ts is the
// export's copy (a test keeps the two the same). Key times are seconds from the text's own start, so moving the text
// moves its keys with it. Needs keyframes.js (KKeyframes) for the curve maths.
(function () {
  "use strict";

  /** What each curve may hold: [min, max, value when not animated]. o = opacity, s = size, x / y = place (share of the frame). */
  const RANGES = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };
  /** The curves in the order the inspector lists them. */
  const PROPS = ["o", "s", "x", "y"];

  /** The easing choices by name, as cubic-bezier numbers [x1, y1, x2, y2] (CSS's); a key with none is a straight line. */
  const EASES = { "ease-in": [0.42, 0, 1, 1], "ease-out": [0, 0, 0.58, 1], "ease-in-out": [0.42, 0, 0.58, 1] };
  /** A curve drawn as this many straight pieces, in the preview and in the export alike (so both give the same values). */
  const STEPS = 8;

  /** A saved easing kept or null (linear, or unusable): a name above, or [x1, y1, x2, y2] (x in 0..1, y in -1..2). */
  function cleanEase(e) {
    if (typeof e === "string") return Object.prototype.hasOwnProperty.call(EASES, e) ? e : null;
    if (!Array.isArray(e) || e.length !== 4 || !e.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    const r = (n) => Math.round(n * 1000) / 1000;
    const c = [r(Math.min(1, Math.max(0, e[0]))), r(Math.min(2, Math.max(-1, e[1]))), r(Math.min(1, Math.max(0, e[2]))), r(Math.min(2, Math.max(-1, e[3])))];
    return c.join() === "0,0,1,1" ? null : c;
  }

  /** The eased share of the way at STEPS + 1 even points of time, for an easing kept by cleanEase. */
  function easeTable(e) {
    const [x1, y1, x2, y2] = typeof e === "string" ? EASES[e] : e;
    const bez = (a, b, s) => 3 * a * (1 - s) * (1 - s) * s + 3 * b * (1 - s) * s * s + s * s * s;
    const out = [];
    for (let i = 0; i <= STEPS; i++) {
      const u = i / STEPS;
      let lo = 0, hi = 1;
      for (let n = 0; n < 40; n++) { const m = (lo + hi) / 2; if (bez(x1, x2, m) < u) lo = m; else hi = m; }
      out.push(i === 0 ? 0 : i === STEPS ? 1 : bez(y1, y2, (lo + hi) / 2));
    }
    return out;
  }

  /** The keys as straight pieces only: a key with an easing `e` becomes STEPS pieces on the way to the next key. */
  function expand(keys) {
    const out = [];
    (keys ?? []).forEach((a, i) => {
      out.push({ t: a.t, v: a.v });
      const b = keys[i + 1], e = a.e ? cleanEase(a.e) : null;
      if (!b || !e) return;
      const tb = easeTable(e);
      for (let j = 1; j < STEPS; j++) out.push({ t: a.t + (b.t - a.t) * (j / STEPS), v: a.v + (b.v - a.v) * tb[j] });
    });
    return out;
  }

  /** Safe keys from anything saved: values in range, straight lines, inside the text's time, a curve that does nothing dropped. */
  function clean(given, duration) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    for (const p of PROPS) {
      const [min, max, rest] = RANGES[p];
      const keys = globalThis.KKeyframes.clean(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k) => {
        const src = Array.isArray(g[p]) ? [...g[p]].reverse().find((q) => q && typeof q.t === "number" && Math.round(q.t * 1000) / 1000 === k.t) : null;
        const e = cleanEase(src?.e);
        return e ? { t: k.t, v: k.v, e } : { t: k.t, v: k.v };
      });
      if (keys.some((k) => k.v !== rest)) out[p] = keys;
    }
    return out;
  }

  /** How the text looks `rel` seconds after its start: { o, s, x, y }. */
  function at(keys, rel) {
    const v = (p) => globalThis.KKeyframes.valueAt(expand(keys?.[p]), rel, RANGES[p][2]);
    return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
  }

  /** The keys with one curve's key set at `rel` (a new key, or the one within 0.04 s moved to this value). Returns new keys. */
  function setKey(keys, prop, rel, value, duration) {
    const [min, max] = RANGES[prop];
    const cur = (keys?.[prop] ?? []).map((k) => ({ ...k }));
    const t = Math.min(Math.max(0, rel), Number.isFinite(duration) ? duration : rel);
    const next = [...cur.filter((k) => Math.abs(k.t - t) >= 0.04), { t, v: Math.min(max, Math.max(min, value)) }];
    return clean({ ...keys, [prop]: next }, duration);
  }

  /** The keys without the key of `prop` nearest to `rel` (within 0.2 s); the whole curve goes when it was the last. */
  function removeKey(keys, prop, rel, duration) {
    const cur = keys?.[prop] ?? [];
    let at = -1, best = 0.2;
    cur.forEach((k, i) => { const d = Math.abs(k.t - rel); if (d <= best) { best = d; at = i; } });
    if (at < 0) return clean(keys, duration);
    const next = cur.filter((_, i) => i !== at);
    const rest = { ...keys };
    delete rest[prop];
    return clean(next.length ? { ...rest, [prop]: next } : rest, duration);
  }

  /** Whether any curve has a key within 0.2 s of `rel` (the inspector shows the key button lit). */
  const hasKeyAt = (keys, prop, rel) => (keys?.[prop] ?? []).some((k) => Math.abs(k.t - rel) <= 0.2);

  globalThis.KTextKeys = { RANGES, PROPS, EASES, STEPS, expand, clean, at, setKey, removeKey, hasKeyAt };
})();
