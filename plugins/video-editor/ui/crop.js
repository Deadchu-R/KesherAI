// The video editor's free-angle straighten and crop for one clip, as pure functions (no page, no clock), so the same code
// runs in the player, in the saved project and in a test. packages/core/src/video-crop.ts holds the export's copy of
// `clean` and `insideRect` (a test keeps them the same).
//
// A clip's `crop` is { x, y, w, h, angle? }: fractions of the picture (after its quarter turn and flips, see orient.js) and
// `angle` in degrees clockwise, at most 45. The picture is turned by the angle about its middle, then the upright rectangle
// is cut out of it. The player shows it as a CSS transform plus a clip-path, the export as FFmpeg's rotate and crop.
(function () {
  "use strict";

  const MIN_CROP = 0.1;
  const MAX_ANGLE = 45;
  const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  /**
   * The crop from what is saved or sent, in a safe form: the rectangle inside the picture and at least 10% each way, the
   * angle within 45 degrees and to a tenth.
   *
   * @param g - `{ x, y, w, h, angle? }` or anything.
   * @returns The crop, or undefined when it leaves the picture as it is.
   */
  function clean(g) {
    if (!g || typeof g !== "object") return undefined;
    const n = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
    const w = round(clamp(n(g.w, 1), MIN_CROP, 1), 4), h = round(clamp(n(g.h, 1), MIN_CROP, 1), 4);
    const x = round(clamp(n(g.x, 0), 0, 1 - w), 4), y = round(clamp(n(g.y, 0), 0, 1 - h), 4);
    const angle = round(clamp(n(g.angle, 0), -MAX_ANGLE, MAX_ANGLE), 1);
    if (!x && !y && w === 1 && h === 1 && !angle) return undefined;
    return { x, y, w, h, ...(angle ? { angle } : {}) };
  }

  /**
   * The biggest upright rectangle of a shape that fits inside a picture turned by `angle` (no empty corner), centred.
   *
   * @param angle - Degrees clockwise.
   * @param W - The picture's width (any unit).
   * @param H - Its height (same unit).
   * @param aspect - Width over height of the wanted rectangle (`W / H` keeps the picture's shape).
   * @returns The rectangle as fractions of the picture.
   */
  function insideRect(angle, W, H, aspect) {
    const t = (Math.abs(angle) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    const a = aspect > 0 && Number.isFinite(aspect) ? aspect : W / H;
    const hh = Math.min(W / 2 / (a * c + s), H / 2 / (a * s + c));
    const hw = hh * a;
    return { x: round(0.5 - hw / W, 4), y: round(0.5 - hh / H, 4), w: round((2 * hw) / W, 4), h: round((2 * hh) / H, 4) };
  }

  /**
   * The crop after the angle is changed (the slider): the rectangle is made the biggest of its own shape that still fits
   * inside the turned picture, so no empty corner shows (Photoshop's Straighten, Lightroom's constrain to image).
   *
   * @param c - The clip's current crop (or nothing).
   * @param angle - The new angle in degrees.
   * @param W - The picture's width in pixels (after its quarter turn).
   * @param H - Its height.
   * @returns The new crop (undefined when it is back to untouched).
   */
  function straighten(c, angle, W, H) {
    const cur = clean(c) ?? { x: 0, y: 0, w: 1, h: 1 };
    const r = insideRect(angle, W, H, (cur.w * W) / (cur.h * H));
    return clean({ ...r, angle });
  }

  /**
   * A crop of a chosen shape: the biggest centred rectangle of that shape, inside the picture at the current angle.
   *
   * @param c - The clip's current crop (only its angle is kept).
   * @param ratio - "16:9", "9:16", "1:1", "4:5", "4:3", "3:4" or "free" (back to the whole picture).
   * @param W - The picture's width in pixels (after its quarter turn).
   * @param H - Its height.
   */
  function shape(c, ratio, W, H) {
    const angle = clean(c)?.angle ?? 0;
    const m = /^(\d+):(\d+)$/.exec(String(ratio));
    if (!m) return clean({ x: 0, y: 0, w: 1, h: 1, angle });
    return clean({ ...insideRect(angle, W, H, Number(m[1]) / Number(m[2])), angle });
  }

  /** The four sides as percentages trimmed from the picture's left, top, right and bottom (the sliders). */
  function sides(c) {
    const k = clean(c) ?? { x: 0, y: 0, w: 1, h: 1 };
    return { l: Math.round(k.x * 100), t: Math.round(k.y * 100), r: Math.round((1 - k.x - k.w) * 100), b: Math.round((1 - k.y - k.h) * 100) };
  }

  /**
   * The crop with one side moved (a slider), the others kept; a side never goes past 10% from the opposite one.
   *
   * @param c - The clip's current crop (or nothing).
   * @param side - "l", "t", "r" or "b".
   * @param pct - Percent of the picture trimmed from that side (0 to 90).
   */
  function setSide(c, side, pct) {
    const k = clean(c) ?? { x: 0, y: 0, w: 1, h: 1 };
    const p = clamp(Number(pct) || 0, 0, 90) / 100;
    let { x, y, w, h } = k;
    const right = 1 - x - w, bottom = 1 - y - h;
    if (side === "l") { x = Math.min(p, 1 - MIN_CROP - right); w = 1 - x - right; }
    else if (side === "r") { w = Math.max(MIN_CROP, 1 - p - x); }
    else if (side === "t") { y = Math.min(p, 1 - MIN_CROP - bottom); h = 1 - y - bottom; }
    else if (side === "b") { h = Math.max(MIN_CROP, 1 - p - y); }
    return clean({ x, y, w, h, ...(k.angle ? { angle: k.angle } : {}) });
  }

  /** Turns a point about the middle by `deg` degrees (clockwise on a screen whose y goes down). */
  const spin = (p, deg) => {
    const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
  };

  /**
   * The crop after one drag of the box on the picture: "move" slides the whole box, a side handle ("n", "e", "s", "w") moves
   * that side and a corner handle ("nw", "ne", "se", "sw") moves two. The box stays inside the picture and at least 10% each
   * way; the angle is kept. (Photoshop's and CapCut's crop box.)
   *
   * @param c - The clip's current crop (or nothing, the whole picture).
   * @param handle - "move" or a compass handle.
   * @param dx - The drag across, as a fraction of the picture's width (in the crop's own frame, see `frameDelta`).
   * @param dy - The drag down, as a fraction of the picture's height.
   * @returns The new crop (undefined when it is back to untouched).
   */
  function drag(c, handle, dx, dy) {
    const k = clean(c) ?? { x: 0, y: 0, w: 1, h: 1 };
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return clean(k);
    let l = k.x, t = k.y, r = k.x + k.w, b = k.y + k.h;
    if (handle === "move") {
      const mx = clamp(dx, -l, 1 - r), my = clamp(dy, -t, 1 - b);
      l += mx; r += mx; t += my; b += my;
    } else {
      const h = String(handle);
      if (h.includes("w")) l = clamp(l + dx, 0, r - MIN_CROP);
      if (h.includes("e")) r = clamp(r + dx, l + MIN_CROP, 1);
      if (h.includes("n")) t = clamp(t + dy, 0, b - MIN_CROP);
      if (h.includes("s")) b = clamp(b + dy, t + MIN_CROP, 1);
    }
    return clean({ x: l, y: t, w: r - l, h: b - t, ...(k.angle ? { angle: k.angle } : {}) });
  }

  /**
   * A finger's or pointer's move on the screen as a move in the crop's own frame: turned back by the picture's angle and
   * divided by the picture's size on screen, so `drag` can use it.
   *
   * @param px - Pixels across on the screen.
   * @param py - Pixels down.
   * @param angle - The crop's angle in degrees (0 when none).
   * @param ow - The picture's width on screen after its quarter turn, in pixels.
   * @param oh - Its height.
   * @returns `{ dx, dy }` as fractions of the picture (0 when the size is not known yet).
   */
  function frameDelta(px, py, angle, ow, oh) {
    if (!(ow > 0) || !(oh > 0)) return { dx: 0, dy: 0 };
    const q = spin({ x: px, y: py }, -(angle || 0));
    return { dx: q.x / ow, dy: q.y / oh };
  }

  /**
   * What the player needs to show a crop: the CSS transforms (after the move and before the quarter turn, all about the
   * middle of the player) and a clip-path for each of its pictures (the video, the exact-frame canvas, a still), so only
   * the cut rectangle shows, enlarged to fit the player (as the export fits it into the frame).
   *
   * @param crop - The clip's crop (or nothing).
   * @param orient - The clip's quarter turn and flips (orient.js), as the player's picture is shown through it.
   * @param pic - The picture's size on screen before the turn: { w, h } in pixels.
   * @param box - The player's size: { w, h }.
   * @returns `{ turn, scale, clip(elW, elH) }`: `turn` the rotate() text, `scale` the scale-and-shift text, and `clip`
   *   the clip-path value for a picture whose element is elW by elH ("" when the whole picture shows); or undefined.
   */
  function view(crop, orient, pic, box) {
    const c = crop?.windowed ? crop : clean(crop);
    if (!c || !(pic.w > 0) || !(pic.h > 0) || !(box.w > 0) || !(box.h > 0)) return undefined;
    const quarter = orient?.turn ?? 0;
    const side = quarter === 1 || quarter === 3;
    const fit = side ? Math.min(pic.w, pic.h) / Math.max(pic.w, pic.h) : 1;
    // The turned picture's size on screen, then the cut rectangle in the middle-based coordinates after the angle.
    const ow = side ? pic.h * fit : pic.w, oh = side ? pic.w * fit : pic.h;
    const x0 = (c.x - 0.5) * ow, x1 = (c.x + c.w - 0.5) * ow, y0 = (c.y - 0.5) * oh, y1 = (c.y + c.h - 0.5) * oh;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const k = Math.min(box.w / (x1 - x0), box.h / (y1 - y0));
    const angle = c.angle ?? 0;
    const whole = !c.x && !c.y && c.w === 1 && c.h === 1;
    const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }].map((p) => {
      // Back through the angle, then through the quarter turn and flips, to where it is on the picture's own element.
      let q = spin(p, -angle);
      q = { x: q.x / fit, y: q.y / fit };
      q = spin(q, -quarter * 90);
      return { x: orient?.flipH ? -q.x : q.x, y: orient?.flipV ? -q.y : q.y };
    });
    return {
      turn: angle ? `rotate(${angle}deg)` : "",
      scale: `scale(${k.toFixed(4)}) translate(${(-cx).toFixed(2)}px, ${(-cy).toFixed(2)}px)`,
      clip: (elW, elH) => (whole ? "" : `polygon(${corners.map((p) => `${(p.x + elW / 2).toFixed(1)}px ${(p.y + elH / 2).toFixed(1)}px`).join(", ")})`),
    };
  }

  /**
   * The crop at one moment of its keys: a window of size `z` (of the cropped picture) whose centre is `ox` / `oy` from
   * the middle, held inside it (as the export's cropKeysFilter does). `c` itself when the window is everything.
   */
  function windowed(c, z, ox, oy) {
    const s = clamp(Number(z) || 1, 0.25, 1);
    if (s >= 1) return clean(c);
    const k = clean(c) ?? { x: 0, y: 0, w: 1, h: 1 };
    const room = (1 - s) / 2, x = clamp(Number(ox) || 0, -room, room), y = clamp(Number(oy) || 0, -room, room);
    const w = k.w * s, h = k.h * s;
    // Not through clean(): its 10% floor is for a crop the user drags, a window of a small crop may be smaller.
    return { windowed: true, x: k.x + k.w * (room + x), y: k.y + k.h * (room + y), w, h, ...(k.angle ? { angle: k.angle } : {}) };
  }

  globalThis.KCrop = { MIN_CROP, MAX_ANGLE, clean, insideRect, straighten, shape, sides, setSide, drag, frameDelta, view, windowed };
})();
