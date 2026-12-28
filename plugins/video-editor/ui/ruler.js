// The video editor's timeline ruler ticks, as pure functions (no page, no clock).
// Given a video's duration, zoom (pixels per second), viewport width and scroll offset,
// returns only the visible major (labeled) and minor (unlabeled) ticks with their pixel
// positions and formatted labels. Major labels are never closer than 60 px.
(function () {
  "use strict";

  const MIN_LABEL_PX = 60;
  const MIN_MINOR_PX = 10;
  const HOUR = 3600;
  const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, HOUR];
  const SUBS = {
    0.1: 2, 0.2: 2, 0.5: 5,
    1: 5, 2: 2, 5: 5,
    10: 5, 15: 3, 30: 3,
    60: 4, 120: 4, 300: 5,
    600: 5, 900: 3, 1800: 3,
    [HOUR]: 4,
  };

  const round3 = (x) => Math.round(x * 1000) / 1000 || 0;
  const pad2 = (n) => (n < 10 ? "0" + n : String(n));

  /** Smallest nice major interval (in seconds) whose spacing at `pxPerSec` is at least 60 px. */
  function pickStep(pxPerSec) {
    if (!(Number.isFinite(pxPerSec) && pxPerSec > 0)) return 1;
    for (const s of STEPS) {
      if (s * pxPerSec >= MIN_LABEL_PX) return s;
    }
    let mult = 1;
    for (;;) {
      for (const base of [2, 5, 10]) {
        const s = HOUR * mult * base;
        if (s * pxPerSec >= MIN_LABEL_PX) return s;
      }
      mult *= 10;
    }
  }

  /** Number of equal subdivisions per major step that still stay at least 10 px apart. */
  function subdivisions(step, pxPerSec) {
    const n = SUBS[step] ?? 2;
    return (step / n) * pxPerSec >= MIN_MINOR_PX ? n : 1;
  }

  /**
   * Formats a time in seconds as `m:ss` (or `m:ss.d` when `showTenths` is true and fractional),
   * or `h:mm:ss` when `showHours` is true or the time is at least one hour.
   */
  function formatTime(sec, showHours = false, showTenths = false) {
    const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
    let whole;
    let frac = 0;
    if (showTenths) {
      const tenths = Math.round(s * 10);
      whole = Math.floor(tenths / 10);
      frac = tenths % 10;
    } else {
      whole = Math.round(s);
    }
    const h = Math.floor(whole / HOUR);
    const m = Math.floor((whole % HOUR) / 60);
    const rem = whole % 60;
    const base = showHours || whole >= HOUR ? `${h}:${pad2(m)}:${pad2(rem)}` : `${m}:${pad2(rem)}`;
    return frac > 0 ? `${base}.${frac}` : base;
  }

  /**
   * Visible ruler ticks `{ t, x, label, major }` for the viewport `[scroll, scroll + width]`.
   * `t` is the time in seconds; `x` is the pixel offset from the left edge of the viewport
   * (`t * pxPerSec - scroll`). Major ticks carry a formatted `label` and are spaced >= 60 px.
   */
  function ticks(duration, pxPerSec, width, scroll = 0) {
    if (
      !(Number.isFinite(duration) && duration > 0) ||
      !(Number.isFinite(pxPerSec) && pxPerSec > 0) ||
      !(Number.isFinite(width) && width > 0)
    ) {
      return [];
    }
    const scrollStart = Math.max(0, Number.isFinite(scroll) ? scroll : 0);
    const fromT = scrollStart / pxPerSec;
    const toT = Math.min(duration, (scrollStart + width) / pxPerSec);
    if (fromT > duration + 1e-9 || toT < fromT) return [];

    const step = pickStep(pxPerSec);
    const subs = subdivisions(step, pxPerSec);
    const minorStep = step / subs;
    const showHours = duration >= HOUR;
    const showTenths = step < 1;

    const first = Math.max(0, Math.ceil((fromT - 1e-9) / minorStep));
    const last = Math.floor((toT + 1e-9) / minorStep);
    const out = [];
    for (let i = first; i <= last; i++) {
      const t = round3(i * minorStep);
      if (t > duration + 1e-9) break;
      const x = round3(t * pxPerSec - scrollStart);
      if (x < -1e-6 || x > width + 1e-6) continue;
      const major = i % subs === 0;
      out.push({
        t,
        x: x < 0 ? 0 : x > width ? width : x,
        label: major ? formatTime(t, showHours, showTenths) : "",
        major,
      });
    }
    return out;
  }

  globalThis.KRuler = { MIN_LABEL_PX, pickStep, formatTime, ticks };
})();
