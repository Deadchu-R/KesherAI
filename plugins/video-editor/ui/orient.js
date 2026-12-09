// The video editor's turn and flip for one clip, as pure functions (no page, no clock), so the same code runs in the
// player, in the saved project and in a test. packages/core/src/video-orient.ts holds the export's copy of `clean` (a
// test keeps the two the same).
//
// A clip's `orient` is { turn, flipH?, flipV? }: `turn` is the number of clockwise quarter turns (0 to 3); the flips are
// done first, as in Premiere's Rotate with its Flip effects and CapCut's Rotate and Mirror. No setting means untouched.
// The player shows it as a CSS transform (`rotate()` after `scale(-1, 1)`), the export as FFmpeg's hflip, vflip, transpose.
(function () {
  "use strict";

  /**
   * The setting from what is saved or sent, in a safe form.
   *
   * @param o - `{ turn?, flipH?, flipV? }` or anything.
   * @returns The setting, or undefined when it leaves the picture as it is.
   */
  function clean(o) {
    const g = o && typeof o === "object" ? o : {};
    const raw = Number(g.turn ?? 0);
    const q = Number.isFinite(raw) ? (Math.abs(raw) >= 4 || raw % 1 !== 0 ? Math.round(raw / 90) : Math.round(raw)) : 0;
    const turn = ((q % 4) + 4) % 4, flipH = g.flipH === true, flipV = g.flipV === true;
    if (!turn && !flipH && !flipV) return undefined;
    return { turn, ...(flipH ? { flipH } : {}), ...(flipV ? { flipV } : {}) };
  }

  /** Whether the picture lies on its side (a quarter or three quarter turn). */
  const sideways = (o) => !!o && (o.turn === 1 || o.turn === 3);

  /**
   * The setting after one more quarter turn.
   *
   * @param o - The clip's current setting (or nothing).
   * @param dir - 1 for clockwise, -1 for counter-clockwise.
   * @returns The new setting (undefined when it is back to untouched).
   */
  function turnBy(o, dir) {
    const c = clean(o) ?? { turn: 0 };
    return clean({ ...c, turn: c.turn + (dir < 0 ? 3 : 1) });
  }

  /**
   * The setting with one flip switched.
   *
   * @param o - The clip's current setting (or nothing).
   * @param axis - "h" (mirror left and right) or "v" (top and bottom).
   * @returns The new setting (undefined when it is back to untouched).
   */
  function flip(o, axis) {
    const c = clean(o) ?? { turn: 0 };
    return clean(axis === "v" ? { ...c, flipV: !c.flipV } : { ...c, flipH: !c.flipH });
  }

  /**
   * The CSS transform for the player: the flips, then the turn; a clip on its side is shrunk so the whole picture still
   * fits in the player's box (a wide box turned by a quarter needs the short side over the long one).
   *
   * @param o - A setting.
   * @param w - The player box's width in pixels.
   * @param h - The player box's height in pixels.
   * @returns For example `rotate(90deg) scale(-1, 1) scale(0.5625)`, or "" for none.
   */
  function css(o, w, h) {
    const c = clean(o);
    if (!c) return "";
    const fit = sideways(c) && w > 0 && h > 0 ? Math.min(w, h) / Math.max(w, h) : 1;
    const parts = [];
    if (fit !== 1) parts.push(`scale(${fit.toFixed(4)})`);
    if (c.turn) parts.push(`rotate(${c.turn * 90}deg)`);
    if (c.flipH || c.flipV) parts.push(`scale(${c.flipH ? -1 : 1}, ${c.flipV ? -1 : 1})`);
    return parts.join(" ");
  }

  globalThis.KOrient = { clean, sideways, turnBy, flip, css };
})();
