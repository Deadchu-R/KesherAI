/* global document, ImageData */
// The UV panel's picture (design ModelUvPanel): the chosen part's UV layout drawn on a checker, so stretching, mirroring
// and overlap can be seen at a glance. A plain function on a canvas (no three.js): the editor hands it the uv numbers and the
// triangles. Mirrored triangles (the picture would show backwards) are filled red; the 0-1 picture is the framed square and a
// little room is kept around it so a layout that reaches outside (a tiling one) can still be seen.
import { checkerPixels, uvFlips } from "./uv-project.js";

/** The most triangles drawn (a bigger layout is drawn every n-th triangle, so the panel stays quick). */
export const MAX_DRAWN = 30000;

/** The room kept around the 0-1 picture, as a fraction of the canvas on each side. */
const PAD = 0.06;

/**
 * Draws a layout.
 *
 * @param {HTMLCanvasElement} cv  The canvas (any size; it is drawn at its own pixel size).
 * @param {{uv: ArrayLike<number>, index: ArrayLike<number> | null}} layout  u,v per corner, and the triangles' corners (none: every three).
 * @param {{accent: string, line: string, ink: string}} colors  CSS colours from the page.
 * @returns {{triangles: number, drawn: number}} how many triangles there are and how many were drawn
 */
export function drawUv(cv, layout, colors) {
  const g = cv.getContext("2d"), w = cv.width, h = cv.height, { uv, index } = layout;
  g.clearRect(0, 0, w, h);
  const x0 = w * PAD, y0 = h * PAD, sw = w * (1 - 2 * PAD), sh = h * (1 - 2 * PAD);
  // The checker under the layout: the same picture the 3D checker uses, drawn through a small offscreen canvas.
  const cell = document.createElement("canvas");
  cell.width = cell.height = 64;
  cell.getContext("2d").putImageData(new ImageData(checkerPixels(64, 8), 64, 64), 0, 0);
  g.globalAlpha = 0.55;
  g.drawImage(cell, x0, y0, sw, sh);
  g.globalAlpha = 1;
  g.strokeStyle = colors.ink; g.lineWidth = 1.5; g.strokeRect(x0, y0, sw, sh);
  const tris = Math.floor((index && index.length ? index.length : uv.length / 2) / 3);
  if (!tris) return { triangles: 0, drawn: 0 };
  const flips = uvFlips(uv, index), every = Math.max(1, Math.ceil(tris / MAX_DRAWN));
  const at = (t, k) => (index && index.length ? index[t * 3 + k] : t * 3 + k);
  const px = (i) => x0 + uv[i * 2] * sw, py = (i) => y0 + uv[i * 2 + 1] * sh;
  let drawn = 0;
  g.lineWidth = 1; g.strokeStyle = colors.accent; g.lineJoin = "round";
  for (let t = 0; t < tris; t += every) {
    const a = at(t, 0), b = at(t, 1), c = at(t, 2);
    g.beginPath(); g.moveTo(px(a), py(a)); g.lineTo(px(b), py(b)); g.lineTo(px(c), py(c)); g.closePath();
    if (flips[t] === 1) { g.fillStyle = "rgba(255,90,90,0.35)"; g.fill(); }
    g.stroke();
    drawn++;
  }
  return { triangles: tris, drawn };
}
