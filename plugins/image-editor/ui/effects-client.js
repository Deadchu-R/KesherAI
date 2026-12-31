/* global Worker, Blob, URL, setTimeout, clearTimeout */
// The page's side of the picture effects: starts effects-worker.js and runs one effect from effects.js over RGBA
// bytes. The editor page is sandboxed (no origin), where Chromium starts only a CLASSIC worker from a Blob URL
// (a module worker fails), so the Blob is one line that imports the worker file. A browser that refuses that gets
// the old way: the effect runs on the page. After a few idle minutes the worker is ended, which frees everything
// it held. Not wired into the editor yet.

/** Idle time (ms) after which the worker is ended. */
export const IDLE_MS = 3 * 60 * 1000;

/** A real worker over effects-worker.js. */
function startWorker() {
  const src = `import(${JSON.stringify(new URL("./effects-worker.js", import.meta.url).href)}).catch(() => postMessage({ type: "failed" }));`;
  const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
  try { return new Worker(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 10_000); }
}

/**
 * Makes a `runFx` that runs one effect in a worker.
 *
 * @param env - For tests: `start` (makes the worker), `inline` (the on-page fallback), `idleMs`.
 * @returns `runFx(w, h, fx, data, { mask, scale, onProgress })`: resolves with the effect's bytes (the same
 *   `Uint8ClampedArray` the direct call would leave), rejects with an `Error` (with a `code` when the effect set
 *   one). Starting a newer job cancels the older one: the older promise rejects with `code: "cancelled"`.
 */
export function createFx({ start = startWorker, inline = async (w, h, fx, data, opts) => { const { applyFx } = await import("./effects.js"); applyFx(data, w, h, fx, opts); return data; }, idleMs = IDLE_MS } = {}) {
  let worker = null, idle = null, seq = 0, onPage = false;
  const drop = () => { clearTimeout(idle); worker?.w.terminate(); worker = null; };
  /** The worker once it says it is ready; rejects when it cannot start. */
  function open() {
    if (worker) return worker.ready;
    const w = start();
    const ready = new Promise((resolve, reject) => {
      w.onmessage = ({ data }) => {
        if (data?.type === "ready") resolve(w);
        else if (data?.type === "failed") reject(new Error("The worker could not load its files."));
      };
      w.onerror = (e) => { e?.preventDefault?.(); reject(new Error(e?.message || "The worker did not start.")); };
    });
    worker = { w, ready };
    return ready;
  }
  return async function runFx(w, h, fx, data, { mask, scale, onProgress } = {}) {
    clearTimeout(idle);
    let workerW = null;
    if (!onPage) {
      try { workerW = await open(); } catch { drop(); onPage = true; }
    }
    if (!workerW) return inline(w, h, fx, data, { mask, scale, onProgress });
    const id = ++seq;
    try {
      return await new Promise((resolve, reject) => {
        const fail = (code, message) => reject(Object.assign(new Error(message), { code }));
        workerW.onerror = (e) => { e?.preventDefault?.(); drop(); fail("load", `The effect failed: ${e?.message ?? "the worker stopped"}`); };
        workerW.onmessage = ({ data: msg }) => {
          if (msg?.id !== id) return;
          if (msg.type === "progress") onProgress?.(msg.p);
          else if (msg.type === "done") resolve(new Uint8ClampedArray(msg.data));
          else if (msg.type === "cancelled") fail("cancelled", "The effect was cancelled.");
          else if (msg.type === "error") fail(msg.code, msg.message);
        };
        // A newer job cancels the older one: tell the worker, and settle the older promise at once.
        const prev = workerW._prev;
        if (prev) { workerW.postMessage({ type: "cancel", id: prev.id }); prev.reject(Object.assign(new Error("The effect was cancelled."), { code: "cancelled" })); }
        workerW._prev = { id, reject };
        const copy = Uint8ClampedArray.from(data);
        const buffers = [copy.buffer];
        if (mask) buffers.push(mask.buffer);
        workerW.postMessage({ type: "run", id, w, h, fx, scale, data: copy.buffer, mask: mask ? Uint8Array.from(mask).buffer : undefined }, buffers);
      });
    } finally {
      clearTimeout(idle);
      if (worker) idle = setTimeout(drop, idleMs);
    }
  };
}
