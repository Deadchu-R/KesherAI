// The video editor's colour wheels (lift / gamma / gain) and LUT check, as pure functions (no page, no clock), so the same
// code runs in the player, in the saved project and in a test. packages/core/src/video-lut.ts holds the export's copy of
// the wheel maths (a test keeps the two the same).
//
// A clip's `grade` is { lift, gamma, gain }, each a puck { x, y } inside the unit disc (the middle = no change), like the
// three wheels on DaVinci Resolve's colour page. A clip's `lut` is a number: which of the project's LUTs (`.cube`) is put over it.
(function () {
  "use strict";

  const WHEELS = ["lift", "gamma", "gain"];
  /** How far a puck at the edge moves each channel (lift adds, gain scales, gamma bends). */
  const STRENGTH = { lift: 0.25, gamma: 0.5, gain: 0.5 };
  const r2 = (x) => Math.round(x * 100) / 100;
  /** The biggest .cube text taken (characters), and how many LUTs a project keeps. */
  const MAX_CUBE_CHARS = 8_000_000, MAX_LUTS = 4;

  /** A safe grade from anything saved or sent: finite pucks kept inside the disc, rounded, pucks in the middle dropped; `undefined` when nothing is left. */
  function clean(given) {
    if (!given || typeof given !== "object") return undefined;
    const out = {};
    for (const n of WHEELS) {
      const x = given[n]?.x, y = given[n]?.y;
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      const len = Math.hypot(x, y), k = len > 1 ? 1 / len : 1;
      const p = { x: r2(x * k), y: r2(y * k) };
      if (p.x !== 0 || p.y !== 0) out[n] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }

  /** The grade with one wheel's puck moved to (x, y) (a new object; a puck in the middle is dropped). */
  function set(grade, wheel, x, y) {
    return clean({ ...(grade ?? {}), [wheel]: { x, y } });
  }

  /** The red, green and blue push of a puck: three channels 120 degrees apart, always adding up to zero. */
  function wheelRgb(w) {
    const s = Math.sqrt(3) / 2;
    return [w.x, -w.x / 2 + w.y * s, -w.x / 2 - w.y * s];
  }

  /** One channel's lift (added), gain (multiplied) and power (the result is raised to it). */
  function channel(g, c) {
    const o = (n) => (g[n] ? wheelRgb(g[n])[c] * STRENGTH[n] : 0);
    return { lift: o("lift"), gain: 1 + o("gain"), power: 2 ** -o("gamma") };
  }

  /** One channel's output for an input between 0 and 1: `(gain * (x + lift * (1 - x))) ^ power`, kept between 0 and 1. */
  function value(g, c, x) {
    const k = channel(g, c);
    const v = Math.min(1, Math.max(0, k.gain * (x + k.lift * (1 - x))));
    return Math.min(1, Math.max(0, v ** k.power));
  }

  /** The samples of one channel's curve (for an SVG `feFuncR/G/B` `table`): `n` points from 0 to 1, as a string. */
  function table(g, c, n = 17) {
    return Array.from({ length: n }, (_, i) => value(g, c, i / (n - 1)).toFixed(4)).join(" ");
  }

  /**
   * Checks the text of a `.cube` file before it is kept or sent: not too big, a 3D LUT, a size of 2 to 65 and exactly that
   * many rows of three numbers (the export parses it again, `parseCube` in video-lut.ts).
   * @param {string} text the file's text
   * @returns {{size:number,title:string}} what it is
   * @throws {Error} when it is not a usable 3D LUT
   */
  function checkCube(text) {
    if (typeof text !== "string" || text.length > MAX_CUBE_CHARS) throw new Error("too big");
    let size = 0, rows = 0, title = "";
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, "").trim();
      if (!line) continue;
      const key = line.split(/\s+/)[0];
      if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "").slice(0, 80);
      else if (key === "LUT_1D_SIZE") throw new Error("1D");
      else if (key === "LUT_3D_SIZE") size = Number(line.split(/\s+/)[1]);
      else if (/^[A-Z_]+\d*$/.test(key)) continue;
      else if (line.split(/\s+/).slice(0, 3).filter((v) => v !== "" && Number.isFinite(Number(v))).length === 3) rows++;
      else throw new Error("row");
    }
    if (!Number.isInteger(size) || size < 2 || size > 65) throw new Error("size");
    if (rows !== size ** 3) throw new Error("rows");
    return { size, title };
  }

  globalThis.KGrade = { WHEELS, STRENGTH, MAX_LUTS, clean, set, wheelRgb, channel, value, table, checkCube };
})();
