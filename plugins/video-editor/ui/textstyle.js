// The video editor's title styles as pure functions (no page, no canvas): the size, colour and outline of a text. The
// text is drawn in the page into one PNG that both the player and the FFmpeg export show, so this one file is the whole
// look for both. Like CapCut's text panel and Premiere's Essential Graphics: size, fill colour, outline.
(function () {
  "use strict";

  /** Sizes: the frame's height divided by this (as before: s, m, l; xs and xl are new). */
  const SIZES = { xs: 32, s: 24, m: 17, l: 10, xl: 7 };
  /** Fill colours one may choose (plain hex, so nothing but a colour can reach the canvas). */
  const COLORS = ["#ffffff", "#ffd400", "#ff4d4d", "#4dd2ff", "#7dff6b", "#000000"];
  /** Outline widths as a share of the text size ("none" has no outline); the default look is "thin". */
  const OUTLINES = { none: 0, thin: 1 / 7, thick: 1 / 3.5 };

  /**
   * The safe title style from anything saved: only known sizes, a colour from the list (or a 6-digit hex), a known outline.
   * Missing fields stay missing (so an older text keeps its look).
   */
  function clean(given) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    if (typeof g.size === "string" && g.size in SIZES) out.size = g.size;
    if (typeof g.color === "string" && /^#[0-9a-f]{6}$/i.test(g.color)) out.color = g.color.toLowerCase();
    if (typeof g.outline === "string" && g.outline in OUTLINES) out.outline = g.outline;
    return out;
  }

  /**
   * What to draw for a text on a frame of height `h`: the font size in pixels, the fill colour, and the outline's colour
   * and width (0 = none). The dark box look never has an outline unless asked; a black text gets a white outline so it
   * stays readable.
   */
  function metrics(h, t) {
    const s = clean(t);
    const size = Math.round(h / (SIZES[s.size] ?? (t?.style === "big" ? 8 : 17)));
    const fill = s.color ?? "#ffffff";
    const outline = s.outline ?? (t?.style === "box" ? "none" : "thin");
    return { size, fill, strokeWidth: OUTLINES[outline] * size, stroke: fill === "#000000" ? "rgba(255,255,255,0.9)" : "rgba(0,0,0,0.85)" };
  }

  globalThis.KTextStyle = { SIZES, COLORS, OUTLINES, clean, metrics };
})();
