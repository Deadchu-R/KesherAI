// The video editor's time ruler, as pure functions (no page, no clock): which ticks to draw above the timeline for a
// range of the edit, and where a moment lands on the ruler (and back). packages/core/src/video-ruler.test.ts tests the
// page's copy. Times are seconds of the edit as played; x is pixels from the left of the ruler.
(function () {
  "use strict";

  const MIN_MAJOR_PX = 60; // labels never sit closer than this, so they never overlap
  const MINOR_DIVISIONS = 5; // minor ticks between two majors
  const EPS = 1e-9;

  const pad2 = (n) => String(n).padStart(2, "0");

  /** The frame count a timecode shows for `fps` (29.97 counts as 30, as timecode does). */
  const nominalFps = (fps) => (Math.abs(fps - 29.97) < 0.05 ? 30 : Math.round(fps));

  /**
   * "mm:ss" (or "hh:mm:ss" once hours are needed), with ":ff" when `withFrames` is set.
   * @param {number} t seconds of the edit
   * @param {number} fps frames per second, for the frame part
   * @param {boolean} withFrames show the frame number too
   */
  function formatTime(t, fps, withFrames) {
    if (!withFrames) {
      const s = Math.max(0, Math.round(t));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      return h ? `${pad2(h)}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`;
    }
    const nominal = nominalFps(fps);
    const frame = Math.max(0, Math.round(t * fps));
    const ff = frame % nominal;
    const ss = Math.floor(frame / nominal) % 60;
    const mm = Math.floor(frame / (nominal * 60)) % 60;
    const hh = Math.floor(frame / (nominal * 3600));
    return hh ? `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}` : `${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
  }

  /** The smallest nice step (whole frames, then whole seconds) that keeps majors at least MIN_MAJOR_PX apart. */
  function majorStepFor(pxPerSec, fps) {
    const target = MIN_MAJOR_PX / pxPerSec;
    const nominal = nominalFps(fps); // 29.97 steps like 30, as timecode does
    const ladder = [...[1, 2, 5, 10, 15, 30].map((f) => f / nominal), 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400]
      .sort((a, b) => a - b)
      .filter((v, i, a) => i === 0 || v - a[i - 1] > EPS);
    return ladder.find((v) => v >= target - EPS) ?? ladder[ladder.length - 1];
  }

  /**
   * The ticks for `startSec..endSec` drawn over `widthPx` pixels: majors (with a label) and minors (label "") between
   * them, sorted by x. Sub-second majors show frames; labels never sit closer than MIN_MAJOR_PX. Bad input gives [].
   * @param {number} startSec first second shown
   * @param {number} endSec last second shown
   * @param {number} widthPx pixels the ruler spans
   * @param {number} fps frames per second
   * @returns {Array<{x: number, t: number, major: boolean, label: string}>}
   */
  function rulerTicks(startSec, endSec, widthPx, fps) {
    if (![startSec, endSec, widthPx, fps].every(Number.isFinite) || endSec <= startSec || widthPx <= 0 || fps <= 0) return [];
    const pxPerSec = widthPx / (endSec - startSec);
    const majorStep = majorStepFor(pxPerSec, fps);
    const withFrames = majorStep < 1 - EPS;
    const minorStep = majorStep * fps >= MINOR_DIVISIONS - EPS || majorStep < 1 - EPS ? majorStep / MINOR_DIVISIONS : majorStep;
    const out = [];
    const push = (t, major) => {
      const x = (t - startSec) * pxPerSec;
      if (x < -EPS || x > widthPx + EPS) return;
      out.push({ x, t, major, label: major ? formatTime(t, fps, withFrames) : "" });
    };
    for (let k = Math.ceil(startSec / majorStep - EPS); k * majorStep <= endSec + EPS; k++) push(k * majorStep, true);
    if (minorStep < majorStep - EPS) {
      for (let k = Math.ceil(startSec / minorStep - EPS); k * minorStep <= endSec + EPS; k++) {
        const t = k * minorStep;
        if (Math.abs(t / majorStep - Math.round(t / majorStep)) < 1e-6) continue; // a major, not a minor
        push(t, false);
      }
    }
    out.sort((a, b) => a.x - b.x);
    return out;
  }

  /**
   * The second at pixel `x` of a ruler showing `startSec..endSec` over `widthPx` pixels; the exact inverse of `xAt`.
   * Bad input gives NaN.
   * @param {number} x pixels from the left of the ruler
   * @param {number} startSec first second shown
   * @param {number} endSec last second shown
   * @param {number} widthPx pixels the ruler spans
   */
  function timeAt(x, startSec, endSec, widthPx) {
    if (![x, startSec, endSec, widthPx].every(Number.isFinite) || endSec <= startSec || widthPx <= 0) return NaN;
    return startSec + (x / widthPx) * (endSec - startSec);
  }

  /**
   * The pixel of second `t` on a ruler showing `startSec..endSec` over `widthPx` pixels; the exact inverse of `timeAt`.
   * Bad input gives NaN.
   * @param {number} t seconds of the edit
   * @param {number} startSec first second shown
   * @param {number} endSec last second shown
   * @param {number} widthPx pixels the ruler spans
   */
  function xAt(t, startSec, endSec, widthPx) {
    if (![t, startSec, endSec, widthPx].every(Number.isFinite) || endSec <= startSec || widthPx <= 0) return NaN;
    return ((t - startSec) / (endSec - startSec)) * widthPx;
  }

  globalThis.KRuler = { rulerTicks, timeAt, xAt };
})();
