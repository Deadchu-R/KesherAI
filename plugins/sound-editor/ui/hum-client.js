/* global Worker, Blob, URL, setTimeout, clearTimeout */
// The page's side of hum to notes: starts hum-worker.js, answers its game checks and hands back the notes. The editor
// page is sandboxed (no origin), where Chromium starts only a CLASSIC worker from a Blob URL (a module worker fails),
// so the Blob is one line that imports the worker file. A browser that refuses that gets the old way: the model runs on
// the page. After a few idle minutes the worker is ended, which frees the model and everything it held.

/** Idle time (ms) after which the worker is ended. */
export const IDLE_MS = 3 * 60 * 1000;

/** A real worker over hum-worker.js. */
function startWorker() {
  const src = `import(${JSON.stringify(new URL("./hum-worker.js", import.meta.url).href)}).catch(() => postMessage({ type: "failed" }));`;
  const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
  try { return new Worker(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 10_000); }
}

/**
 * Makes a `humToNotes` that runs in a worker.
 *
 * @param env - For tests: `start` (makes the worker), `inline` (the on-page fallback), `idleMs`.
 * @returns `run(samples, rate, { guard, onProgress })`; it rejects like basic-pitch.js, with a `code`.
 */
export function createHum({ start = startWorker, inline = async (...a) => (await import("./basic-pitch.js")).humToNotes(...a), idleMs = IDLE_MS } = {}) {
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
  return async function humInWorker(samples, rate, { guard, onProgress } = {}) {
    clearTimeout(idle);
    let w = null;
    if (!onPage) {
      try { w = await open(); } catch { drop(); onPage = true; }
    }
    if (!w) return inline(samples, rate, { guard, onProgress });
    const id = ++seq;
    try {
      return await new Promise((resolve, reject) => {
        const fail = (code, message) => reject(Object.assign(new Error(message), { code }));
        w.onerror = (e) => { e?.preventDefault?.(); drop(); fail("load", `The note model failed: ${e?.message ?? "the worker stopped"}`); };
        w.onmessage = async ({ data }) => {
          if (data?.type === "guard") {
            const why = guard ? await guard().catch((e) => String(e?.message ?? e)) : "";
            w.postMessage({ type: "guard", ask: data.ask, why });
          } else if (data?.id !== id) return;
          else if (data.type === "progress") onProgress?.(data.p);
          else if (data.type === "done") resolve(data.notes);
          else if (data.type === "error") fail(data.code, data.message);
        };
        const copy = Float32Array.from(samples);
        w.postMessage({ type: "run", id, samples: copy, rate }, [copy.buffer]);
      });
    } finally {
      clearTimeout(idle);
      if (worker) idle = setTimeout(drop, idleMs);
    }
  };
}
