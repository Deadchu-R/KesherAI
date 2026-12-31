// The heavy picture effects off the page's thread: a Web Worker that runs one effect from effects.js over RGBA
// bytes, so a big picture does not freeze the window. effects-client.js starts it and talks to it; the editor is
// not wired to it yet. The worker moves the buffers (transfer, not copy) and reports progress; a newer job
// cancels the older one.
import { applyFx } from "./effects.js";

/**
 * Serves one scope (the worker's own `self`, or a fake one in a test). Messages in: { type: "run", id, w, h, fx,
 * scale?, data, mask? } (data and mask are ArrayBuffers, transferred), { type: "cancel", id }. Messages out:
 * { type: "ready" } once, { type: "progress", id, p }, { type: "done", id, data }, { type: "cancelled", id },
 * { type: "error", id, code, message }.
 *
 * @param scope - Has `postMessage` and takes `onmessage`.
 * @param apply - The effect runner (applyFx).
 */
export function serve(scope, apply = applyFx) {
  let live = null; // the id of the job whose result still counts; a newer run or a cancel replaces it
  scope.onmessage = ({ data }) => {
    if (data?.type === "cancel") { if (data.id === live) live = null; return; }
    if (data?.type !== "run") return;
    const { id, w, h, fx, scale } = data;
    live = id;
    scope.postMessage({ type: "progress", id, p: 0 });
    try {
      const bytes = new Uint8ClampedArray(data.data);
      const mask = data.mask ? new Uint8Array(data.mask) : undefined;
      apply(bytes, w, h, fx, { mask, scale });
      if (live !== id) { scope.postMessage({ type: "cancelled", id }); return; }
      scope.postMessage({ type: "progress", id, p: 1 });
      scope.postMessage({ type: "done", id, data: bytes.buffer }, [bytes.buffer]);
    } catch (e) {
      scope.postMessage({ type: "error", id, code: e?.code, message: String(e?.message ?? e) });
    }
  };
  scope.postMessage({ type: "ready" });
}

// Only inside a real worker (a test imports this file for `serve`).
if (typeof globalThis.WorkerGlobalScope === "function" && globalThis instanceof globalThis.WorkerGlobalScope) serve(globalThis);
