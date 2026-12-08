// The video editor's burned-caption look as pure functions (no page, no clock). packages/core/src/video-capstyle.ts
// holds the export's copy of `clean` (a test keeps the two the same).
//
// A look is { size: "s"|"l", color: "yellow"|"cyan"|"green", pos: "middle"|"top", box: true }; a field left out is the
// first look's (medium, white, low in the frame, an outline). FFmpeg draws it in the export (libass), the page's
// preview shows it with CSS so the choice is seen before sending.
(function () {
  "use strict";
  const SIZES = ["s", "m", "l"], COLORS = ["white", "yellow", "cyan", "green"], PLACES = ["bottom", "middle", "top"];
  /** The preview's colours (the same as the export's) and font sizes (as a share of the picture's width). */
  const CSS_COLOR = { white: "#ffffff", yellow: "#ffe600", cyan: "#00e5ff", green: "#7cfc00" };
  const CSS_SIZE = { s: 3.2, m: 4, l: 5.6 };

  /** A safe look from anything saved or sent: listed values only; the first look's values dropped; `undefined` when empty. */
  function clean(given) {
    if (!given || typeof given !== "object") return undefined;
    const out = {};
    if (SIZES.includes(given.size) && given.size !== "m") out.size = given.size;
    if (COLORS.includes(given.color) && given.color !== "white") out.color = given.color;
    if (PLACES.includes(given.pos) && given.pos !== "bottom") out.pos = given.pos;
    if (given.box === true) out.box = true;
    return Object.keys(out).length ? out : undefined;
  }

  /** The look with one field changed (a new object); a value that is the first look's (or not listed) removes the field. */
  function set(style, name, value) {
    const v = { ...(style ?? {}) };
    if (name === "size" || name === "color" || name === "pos") { if (value === undefined || value === "") delete v[name]; else v[name] = value; }
    else if (name === "box") { if (value === true) v.box = true; else delete v.box; }
    return clean(v);
  }

  /** The preview's CSS for a look: { color, fontSize (% of the width), align ("flex-end", "center", "flex-start"), box (rgba or "") }. */
  function preview(style) {
    const s = clean(style) ?? {};
    return { color: CSS_COLOR[s.color ?? "white"], fontSize: CSS_SIZE[s.size ?? "m"], align: { bottom: "flex-end", middle: "center", top: "flex-start" }[s.pos ?? "bottom"], box: s.box ? "rgba(0,0,0,0.6)" : "" };
  }

  globalThis.KCapStyle = { clean, set, preview };
})();
