// The pixel kit's demo scene: one sprite-stacked cottage, turning, with three effects (outline, palette + ordered
// dither, hit flash) that can be switched on and off. It draws at 128×96 and lets CSS scale it up (pixelated).
/* global document, performance, ImageData, requestAnimationFrame */

import { outline, palette, flash } from "./fx.js";
import { cottage, renderStack } from "./stack.js";

const SPACING = 1, TILT = 0.7, FRAMES = 64;

/** Starts the demo on the page's canvas and buttons. */
export function startDemo() {
  const canvas = document.getElementById("view");
  const ctx = canvas.getContext("2d");
  const stats = document.getElementById("stats");
  const layers = cottage();
  const on = { outline: true, palette: true, flash: false, spin: true };
  let angle = 0.6, hitAt = -1, dragX = null;

  // The turned frames are cached by angle step: a stack is cheap, but the cache makes the cost per frame one copy.
  const cache = new Map();
  const frameFor = (a) => {
    const step = ((Math.round((a / (Math.PI * 2)) * FRAMES) % FRAMES) + FRAMES) % FRAMES;
    let img = cache.get(step);
    if (!img) { img = renderStack(layers, (step / FRAMES) * Math.PI * 2, SPACING, TILT); cache.set(step, img); }
    return img;
  };

  for (const key of ["outline", "palette", "flash", "spin"]) {
    const btn = document.getElementById(key === "spin" ? "spin" : `fx-${key}`);
    btn.addEventListener("click", () => {
      on[key] = !on[key];
      btn.setAttribute("aria-pressed", String(on[key]));
      if (key === "flash" && on.flash) hitAt = performance.now();
    });
  }
  canvas.addEventListener("pointerdown", (e) => { dragX = e.clientX; hitAt = performance.now(); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", (e) => {
    if (dragX === null) return;
    angle += (e.clientX - dragX) * 0.02;
    dragX = e.clientX;
  });
  canvas.addEventListener("pointerup", () => { dragX = null; });

  let last = performance.now(), fxMs = 0;
  const tick = (now) => {
    if (on.spin && dragX === null) angle += (now - last) * 0.0008;
    last = now;
    const t0 = performance.now();
    let img = frameFor(angle);
    if (on.palette) img = palette(img);
    if (on.outline) img = outline(img);
    const since = now - hitAt;
    if (on.flash && hitAt >= 0 && since < 160) img = flash(img, 1 - since / 160);
    fxMs = fxMs * 0.9 + (performance.now() - t0) * 0.1;

    ctx.fillStyle = "#2a2a3a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#1f3b2c";
    ctx.beginPath();
    ctx.ellipse(canvas.width / 2, canvas.height / 2 + 22, 22, 22 * TILT, 0, 0, Math.PI * 2);
    ctx.fill();
    const x = Math.round((canvas.width - img.width) / 2), y = Math.round(canvas.height / 2 + 30 - img.height);
    const scratch = new ImageData(img.data, img.width, img.height);
    const tmp = frameCanvas(img.width, img.height);
    tmp.getContext("2d").putImageData(scratch, 0, 0);
    ctx.drawImage(tmp, x, y);
    stats.textContent = `${layers.length} layers · ${img.width}×${img.height} px · effects ${fxMs.toFixed(2)} ms/frame`;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

let spare = null;
function frameCanvas(w, h) {
  if (!spare || spare.width !== w || spare.height !== h) {
    spare = document.createElement("canvas");
    spare.width = w; spare.height = h;
  }
  return spare;
}

startDemo();
