// The worker side of "Hum to notes": Basic Pitch (basic-pitch.js) runs here, off the page's thread, so the page keeps
// drawing while the model reads the windows (X-12). The page side is pitch-run.js. Messages:
//   page -> worker: { id, samples, rate, settings } (one job), { unload: true } (let the model go)
//   worker -> page: { id, progress } (0-1), { id, notes }, { id, error: { code, message } }
// The game guard and stopping stay on the page: it ends the worker when a game starts or the user stops.
/* global self */
import { humToNotes, unload } from "./basic-pitch.js";

/**
 * Handles one message from the page.
 *
 * @param data - The message (see above).
 * @param post - Sends an answer to the page.
 * @param run - The transcription (humToNotes; the tests pass a fake).
 * @param free - Lets the model go (unload).
 * @returns When the job has answered.
 */
export async function handle(data, post, run = humToNotes, free = unload) {
  if (data?.unload) return free();
  const { id, samples, rate, settings } = data ?? {};
  try {
    const notes = await run(samples, rate, { ...settings, onProgress: (p) => post({ id, progress: p }) });
    post({ id, notes });
  } catch (e) {
    post({ id, error: { code: e?.code ?? "load", message: String(e?.message ?? e) } });
  }
}

// Only inside a worker (a page or the tests import this file without starting anything).
if (typeof self !== "undefined" && typeof self.importScripts === "function") {
  self.onmessage = (ev) => void handle(ev.data, (m) => self.postMessage(m));
}
