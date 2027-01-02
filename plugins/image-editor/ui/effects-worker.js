/* global WorkerGlobalScope */
// Web Worker for the picture editor's effects: applies a list of effects (effects.js) to RGBA bytes handed over by the page,
// so a big layer never freezes the page. The pixels are the same as calling applyFx directly.
import { applyFx } from "./effects.js";

/**
 * Applies the effects in order to the bytes in `m.buf` and gives the message to send back.
 * @param {{id?: number, buf: ArrayBuffer, w: number, h: number, effects: Record<string, number|string>[], mask?: ArrayBuffer | null, scale?: number}} m the request
 * @returns {{id?: number, buf: ArrayBuffer} | {id?: number, error: string}} the new bytes (same size), or an error text
 */
export function handleMessage(m) {
  try {
    const data = new Uint8ClampedArray(m.buf);
    const mask = m.mask ? new Uint8Array(m.mask) : undefined;
    for (const fx of m.effects) applyFx(data, m.w, m.h, fx, { mask, scale: m.scale ?? 1 });
    return { id: m.id, buf: data.buffer };
  } catch (e) {
    return { id: m.id, error: e instanceof Error ? e.message : String(e) };
  }
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  globalThis.onmessage = (e) => {
    const r = handleMessage(e.data);
    globalThis.postMessage(r, "buf" in r ? [r.buf] : []);
  };
}
