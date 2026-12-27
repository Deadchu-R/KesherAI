// Module Web Worker for the picture editor's effects: gets one RGBA buffer (transferable), runs the same applyFx as the main
// thread and sends the buffer back. effects.js starts it (applyFxAsync) and falls back to the main thread when it fails.

import { applyFx } from "./effects.js";

/**
 * Runs one job message; pure, so tests can call it without a worker.
 * @param {{buffer: ArrayBuffer, w: number, h: number, fx: Record<string, number|string>, scale?: number, mask?: ArrayBuffer}} msg the job
 * @returns {{ok: boolean, buffer: ArrayBuffer}} the result
 */
export function runJob(msg) {
  const data = new Uint8ClampedArray(msg.buffer);
  applyFx(data, msg.w, msg.h, msg.fx, { scale: msg.scale ?? 1, mask: msg.mask ? new Uint8Array(msg.mask) : undefined });
  return { ok: true, buffer: data.buffer };
}

const scope = /** @type {any} */ (globalThis);
if (typeof scope.WorkerGlobalScope !== "undefined" && scope instanceof scope.WorkerGlobalScope) {
  scope.onmessage = (/** @type {{data: any}} */ e) => {
    try {
      const r = runJob(e.data);
      scope.postMessage(r, [r.buffer]);
    } catch {
      scope.postMessage({ ok: false });
    }
  };
}
