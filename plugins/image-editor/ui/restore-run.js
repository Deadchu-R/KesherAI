/* global URL, Blob, Worker, setTimeout, ImageData */
// Runs the picture editor's denoise off the page (restore.js, in a Web Worker) so the editor never freezes on a big
// picture: band by band with progress, Cancel at any moment, and a live preview of a small piece at full size.
// If a worker cannot be made (no Worker, or blob: refused) the same bands run on the page with a yield between them, so
// progress and Cancel still work (the page only stalls for one band at a time). No model, nothing leaves the page.

import { denoiseBand, workerSource, WORKER_KINDS } from "./restore.js";

/** Pixels worked per band: about a few tens of milliseconds on a phone, so the page keeps painting. */
const BAND_PIXELS = 250_000;
/** The preview piece: this many pixels on a side at full size (one pixel of the picture = one of the preview). */
export const PREVIEW_SIDE = 160;
/** Extra rows and columns around the preview piece so its edges are right (the widest window is 7x7). */
const HALO = 3;

/**
 * Starts a denoise. `data` is copied to the worker and left as it is.
 * @param {{ kind: string, data: Uint8ClampedArray, w: number, h: number, amount: number, opt?: { map?: string, tileable?: boolean }, onProgress?: (done: number) => void }} o
 *   kind: one of WORKER_KINDS; data: RGBA bytes; onProgress gets 0..1 after each band
 * @returns {{ promise: Promise<Uint8ClampedArray>, cancel: () => void }} the promise gives the new RGBA bytes, or rejects
 *   with an Error named "AbortError" after cancel()
 */
export function startDenoise({ kind, data, w, h, amount, opt, onProgress }) {
  if (!WORKER_KINDS.includes(kind)) throw new Error("not a denoise kind");
  const band = Math.max(8, Math.floor(BAND_PIXELS / Math.max(1, w)));
  const out = new Uint8ClampedArray(w * h * 4);
  let stopped = false, worker = null, url = "", fail = () => {};
  const abort = () => Object.assign(new Error("cancelled"), { name: "AbortError" });
  const cleanup = () => { worker?.terminate(); worker = null; if (url) URL.revokeObjectURL(url); url = ""; };

  const promise = new Promise((resolve, reject) => {
    fail = (e) => { cleanup(); reject(e); };
    const put = (y0, y1, bytes) => { out.set(new Uint8ClampedArray(bytes), y0 * w * 4); onProgress?.(y1 / h); };
    try {
      if (typeof Worker === "undefined" || typeof Blob === "undefined") throw new Error("no worker");
      url = URL.createObjectURL(new Blob([workerSource()], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.error) return fail(new Error(m.error));
        if (m.done) { cleanup(); return resolve(out); }
        put(m.y0, m.y1, m.buf);
      };
      worker.onerror = () => { cleanup(); worker = null; if (!stopped) runHere().then(resolve, reject); };
      // Copied, not handed over: if the worker cannot start, the same bytes are still here for the fallback below.
      worker.postMessage({ id: 1, kind, buf: data.buffer, w, h, amount, y0: 0, y1: h, band, opt });
    } catch {
      cleanup();
      runHere().then(resolve, reject);
    }
    /** The fallback: the same bands on the page, one per turn of the event loop. */
    async function runHere() {
      for (let y = 0; y < h; y += band) {
        if (stopped) throw abort();
        const end = Math.min(h, y + band);
        put(y, end, denoiseBand(kind, data, w, h, amount, y, end, opt).buffer);
        await new Promise((ok) => setTimeout(ok, 0));
      }
      return out;
    }
  });
  return { promise, cancel: () => { stopped = true; fail(abort()); } };
}

/**
 * Where the preview piece sits: a square of up to PREVIEW_SIDE pixels around the middle of the area (or around a chosen
 * point), moved inside the picture. Pure, so it is tested.
 * @param {number} w picture width  @param {number} h picture height  @param {{ x: number, y: number }} [at] centre, default the middle
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function previewRect(w, h, at) {
  const pw = Math.min(PREVIEW_SIDE, w), ph = Math.min(PREVIEW_SIDE, h);
  const cx = at?.x ?? w / 2, cy = at?.y ?? h / 2;
  return { x: Math.round(Math.min(Math.max(0, cx - pw / 2), w - pw)), y: Math.round(Math.min(Math.max(0, cy - ph / 2), h - ph)), w: pw, h: ph };
}

/**
 * A live preview: denoises only a small piece of the picture at full size (what a noise filter looks like is only true
 * at 100 %, so a shrunken copy would mislead) and returns it. A newer call should cancel the older one.
 * @param {{ kind: string, canvas: HTMLCanvasElement, amount: number, at?: { x: number, y: number }, opt?: { map?: string } }} o
 * @returns {{ promise: Promise<{ before: ImageData, after: ImageData }>, cancel: () => void }}
 */
export function startPreview({ kind, canvas, amount, at, opt }) {
  const r = previewRect(canvas.width, canvas.height, at);
  // Read a margin around the piece (clamped to the picture) so the filter's window sees the real neighbours.
  const x0 = Math.max(0, r.x - HALO), y0 = Math.max(0, r.y - HALO);
  const x1 = Math.min(canvas.width, r.x + r.w + HALO), y1 = Math.min(canvas.height, r.y + r.h + HALO);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  const raw = g.getImageData(x0, y0, x1 - x0, y1 - y0);
  const run = startDenoise({ kind, data: new Uint8ClampedArray(raw.data), w: raw.width, h: raw.height, amount, opt: { ...opt, tileable: false } }); // a piece is not a tile: its halo is real picture
  const promise = run.promise.then((bytes) => {
    const inner = (src) => {
      const img = new ImageData(r.w, r.h);
      for (let y = 0; y < r.h; y++) img.data.set(src.subarray(((y + r.y - y0) * raw.width + (r.x - x0)) * 4, ((y + r.y - y0) * raw.width + (r.x - x0) + r.w) * 4), y * r.w * 4);
      return img;
    };
    return { before: inner(raw.data), after: inner(bytes) };
  });
  return { promise, cancel: run.cancel };
}
