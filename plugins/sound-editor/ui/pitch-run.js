// The page side of "Hum to notes" in a Web Worker (X-12): the model runs in pitch-worker.js so the page never freezes
// while it reads a long hum. The same rules as basic-pitch.js: nothing loads before the first press, never while a
// game runs (the guard is asked before the start and at every progress step; a "busy" answer ends the worker at
// once), and the worker (with the model and all its memory) is ended after the idle time. When a worker cannot start
// here (an old browser, a refused module worker), the model runs in the page as before, so the button always works.
/* global Worker, Blob, URL, setTimeout, clearTimeout */
import { IDLE_MS, PitchError, humToNotes } from "./basic-pitch.js";

/**
 * Starts the worker. The plugin page is sandboxed (its origin is "null"), so it cannot start a worker from its own
 * files by address; a tiny blob module that imports pitch-worker.js can (the plugin files answer "null" with CORS).
 *
 * @returns A Worker.
 */
export function startWorker() {
  const url = new URL("./pitch-worker.js", import.meta.url).href;
  const blob = URL.createObjectURL(new Blob([`import ${JSON.stringify(url)};`], { type: "text/javascript" }));
  try {
    return new Worker(blob, { type: "module" });
  } finally {
    setTimeout(() => URL.revokeObjectURL(blob), 60000);
  }
}

/**
 * Makes a runner that keeps one worker between presses.
 *
 * @param deps - `makeWorker` (startWorker), `inPage` (humToNotes, used when the worker cannot start), `idleMs`.
 * @returns { run, close }: `run(samples, rate, options)` like humToNotes (options: guard, onProgress, signal and the
 *   extraction settings), `close()` ends the worker now.
 */
export function pitchRunner(deps = {}) {
  const { makeWorker = startWorker, inPage = humToNotes, idleMs = IDLE_MS } = deps;
  let worker = null, broken = false, idle = null, next = 0;
  const close = () => {
    clearTimeout(idle);
    if (worker) worker.terminate();
    worker = null;
  };

  /** One job in the worker; resolves with notes, or { fallback: true } when the worker itself failed to start. */
  const inWorker = (samples, rate, options) => new Promise((resolve, reject) => {
    const { guard, onProgress, signal, ...settings } = options;
    const id = ++next, w = worker;
    let done = false, asking = false;
    const finish = (fn, v, end = false) => {
      if (done) return;
      done = true;
      signal?.removeEventListener?.("abort", onAbort);
      if (end) close();
      fn(v);
    };
    const onAbort = () => finish(reject, new PitchError("aborted", "Stopped."), true);
    signal?.addEventListener?.("abort", onAbort);
    w.onerror = (ev) => {
      ev?.preventDefault?.();
      finish(resolve, { fallback: true }, true);
    };
    w.onmessage = async ({ data }) => {
      if (done || data?.id !== id) return;
      if (data.error) {
        // A model that could not load in the worker (no OffscreenCanvas, a blocked import) gets one try in the page.
        if (data.error.code === "load") return finish(resolve, { fallback: true }, true);
        return finish(reject, new PitchError(data.error.code, data.error.message), data.error.code === "aborted");
      }
      if (data.notes) return finish(resolve, data.notes);
      onProgress?.(data.progress);
      if (!guard || asking) return;
      asking = true;
      const why = await guard().catch(() => "");
      asking = false;
      if (why) finish(reject, new PitchError("blocked", String(why)), true);
    };
    const copy = Float32Array.from(samples); // the caller keeps its own samples
    w.postMessage({ id, samples: copy, rate, settings }, [copy.buffer]);
  });

  /** Notes from a hum, like humToNotes, off the page's thread when it can. */
  const run = async (samples, rate, options = {}) => {
    const { guard, signal } = options;
    if (broken) return inPage(samples, rate, options);
    if (signal?.aborted) throw new PitchError("aborted", "Stopped.");
    const why = guard ? await guard() : "";
    if (why) throw new PitchError("blocked", String(why));
    clearTimeout(idle);
    if (!worker) {
      try { worker = makeWorker(); } catch { broken = true; return inPage(samples, rate, options); }
    }
    try {
      const out = await inWorker(samples, rate, options);
      if (!out?.fallback) return out;
      broken = true;
      return inPage(samples, rate, options);
    } finally {
      if (worker) idle = setTimeout(close, idleMs);
    }
  };
  return { run, close };
}
