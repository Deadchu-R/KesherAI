// Runs picture effects off the main thread. Gets transferred pixel buffers, runs the same applyFx as effects.js.
import { applyFx } from "./effects.js";

/**
 * Handles one job message.
 * @param {{id?: number, buffer: ArrayBuffer, w: number, h: number, fx: Record<string, number|string>, mask?: ArrayBuffer | null, scale?: number}} msg
 * @returns {{id: number|undefined, buffer: ArrayBuffer}} the same bytes, changed
 */
export function handleEffectMessage(msg) {
  const data = new Uint8ClampedArray(msg.buffer);
  const opts = { scale: msg.scale ?? 1 };
  if (msg.mask) opts.mask = new Uint8Array(msg.mask);
  applyFx(data, msg.w, msg.h, msg.fx, opts);
  return { id: msg.id, buffer: data.buffer };
}

const scope = /** @type {any} */ (globalThis);
if (typeof scope.WorkerGlobalScope !== "undefined" && scope instanceof scope.WorkerGlobalScope) {
  scope.onmessage = (/** @type {{data: any}} */ ev) => {
    try {
      const out = handleEffectMessage(ev.data);
      scope.postMessage(out, [out.buffer]);
    } catch (e) {
      scope.postMessage({ id: ev.data?.id, error: String(/** @type {any} */ (e)?.message ?? e) });
    }
  };
}
