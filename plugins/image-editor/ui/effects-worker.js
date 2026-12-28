/* global self */
// Worker for effects.js applyFxAsync: runs the same pure applyFx over a transferred pixel buffer and sends it back.
import { applyFx } from "./effects.js";

self.onmessage = (e) => {
  const { buffer, w, h, fx, scale, mask } = e.data;
  const data = new Uint8ClampedArray(buffer);
  applyFx(data, w, h, fx, { scale, mask });
  self.postMessage({ buffer }, [buffer]);
};
