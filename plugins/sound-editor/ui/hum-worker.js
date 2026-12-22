// The note model off the page's thread: a Web Worker that runs basic-pitch.js, so the editor stays usable while the
// notes are found. hum-client.js starts it and talks to it; the game check stays on the page (it needs the app), so
// the worker asks for it by message before loading the model and between windows.
import { humToNotes } from "./basic-pitch.js";

/**
 * Serves one scope (the worker's own `self`, or a fake one in a test). Messages in: { type: "run", id, samples, rate },
 * { type: "guard", ask, why } (the page's answer). Messages out: { type: "ready" } once, { type: "guard", id, ask },
 * { type: "progress", id, p }, { type: "done", id, notes }, { type: "error", id, code, message }.
 *
 * @param scope - Has `postMessage` and takes `onmessage`.
 * @param run - The transcription (humToNotes).
 */
export function serve(scope, run = humToNotes) {
  const asks = new Map();
  let asked = 0;
  scope.onmessage = async ({ data }) => {
    if (data?.type === "guard") { asks.get(data.ask)?.(data.why); asks.delete(data.ask); return; }
    if (data?.type !== "run") return;
    const { id, samples, rate } = data;
    const guard = () => new Promise((resolve) => { const ask = ++asked; asks.set(ask, resolve); scope.postMessage({ type: "guard", id, ask }); });
    try {
      const notes = await run(samples, rate, { guard, onProgress: (p) => scope.postMessage({ type: "progress", id, p }) });
      scope.postMessage({ type: "done", id, notes });
    } catch (e) {
      scope.postMessage({ type: "error", id, code: e?.code, message: String(e?.message ?? e) });
    }
  };
  scope.postMessage({ type: "ready" });
}

// Only inside a real worker (a test imports this file for `serve`).
if (typeof globalThis.WorkerGlobalScope === "function" && globalThis instanceof globalThis.WorkerGlobalScope) serve(globalThis);
