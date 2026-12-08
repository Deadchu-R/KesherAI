// The video editor's colour correction for one clip, as pure functions (no page, no clock), so the same code runs in the
// player, in the saved project and in a test. packages/core/src/video-color.ts holds the export's copy of clean (a test
// keeps the two the same).
//
// A clip's `color` is { b, c, s }: brightness (-0.5..0.5, 0 = as it is), contrast (0.5..1.5, 1 = as it is) and
// saturation (0..2, 1 = as it is; 0 is black and white). The player shows it as a CSS filter, the export as FFmpeg's `eq`.
// Like DaVinci Resolve's primary controls and CapCut's Adjust panel, one setting per clip; no setting means untouched.
(function () {
  "use strict";

  /** What each setting may be, and its neutral value. */
  const RANGE = { b: { min: -0.5, max: 0.5, def: 0 }, c: { min: 0.5, max: 1.5, def: 1 }, s: { min: 0, max: 2, def: 1 } };
  const round = (x) => Math.round(x * 100) / 100;

  /**
   * A safe colour setting from anything saved or sent: finite numbers only, each kept in its range, values equal to
   * the neutral one dropped. Returns `undefined` when nothing is left (the clip is untouched).
   */
  function clean(given) {
    if (!given || typeof given !== "object") return undefined;
    const out = {};
    for (const [n, r] of Object.entries(RANGE)) {
      const v = given[n];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const k = round(Math.min(r.max, Math.max(r.min, v)));
      if (k !== r.def) out[n] = k;
    }
    return Object.keys(out).length ? out : undefined;
  }

  /** The CSS `filter` for the player ("" for an untouched clip). Brightness is a multiplier there, so it is 1 + b. */
  function css(color) {
    const c = clean(color);
    if (!c) return "";
    return `brightness(${round(1 + (c.b ?? 0))}) contrast(${c.c ?? 1}) saturate(${c.s ?? 1})`;
  }

  /** The clip with one setting changed (a new object; the old one is not changed); a neutral result drops the key. */
  function set(color, name, value) {
    return clean({ ...(color ?? {}), [name]: value });
  }

  globalThis.KColor = { RANGE, clean, css, set };
})();
