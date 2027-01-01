/* global self */
// Module worker: runs one effect (effects.js) off the main thread. In: { id, fx, w, h, buffer, mask?, scale? }. Out: { id, w, h, buffer } (transferred, no copy).
import { applyFx } from "./effects.js";

self.onmessage = (ev) => {
  const { id, fx, w, h, buffer, mask, scale } = ev.data;
  try {
    const data = new Uint8ClampedArray(buffer);
    applyFx(data, w, h, fx, { mask, scale });
    self.postMessage({ id, w, h, buffer: data.buffer }, [data.buffer]);
  } catch (e) {
    self.postMessage({ id, error: String(e?.message ?? e) });
  }
};
