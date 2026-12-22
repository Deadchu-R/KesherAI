/* global atob, setTimeout, clearTimeout, window */
// Runs Spotify's Basic Pitch note model (Apache-2.0) in the page: audio in, notes out (the maths around it is in
// pitch-notes.js). Rules (Roee, 7-8.12): the model is closed by default and loads only at the FIRST use (never at page
// start), never while a game runs (the caller's `guard`, checked before loading and between windows), has no network
// (TensorFlow.js and the model ship in ./vendor/basic-pitch, handed over from memory; the page's CSP says connect-src
// 'none'), and is let go again after a few idle minutes so nothing lingers in memory.
import { MODEL, MAX_SECONDS, assembleFrames, cleanActivations, extractNotes, frameWindows, toModelRate } from "./pitch-notes.js";

/** Idle time (ms) after which the model and its backend are released. */
export const IDLE_MS = 3 * 60 * 1000;
const OUTPUTS = ["Identity_1", "Identity_2"]; // the model's frames and onsets (the contours are not used)

/** An error with a `code` the page turns into a Hebrew or English sentence: "load", "blocked", "tooLong", "silent", "output", "aborted". */
export class PitchError extends Error {
  /**
   * @param code - One of the codes above.
   * @param message - A plain English description (also what a log shows).
   */
  constructor(code, message) {
    super(message);
    this.name = "PitchError";
    this.code = code;
  }
}

let loaded = null; // Promise of { tf, model } while the model is open
let idle = null;

/** @param b64 - Base64 text. @returns The bytes. */
function bytesOf(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Loads TensorFlow.js and the model from the vendored files (WebGL when the browser has it, else the processor). */
async function open() {
  try {
    const [{ tf, loadGraphModel }, { default: json }, { default: weights }] = await Promise.all([
      import("./vendor/basic-pitch/tf.js"),
      import("./vendor/basic-pitch/model-json.js"),
      import("./vendor/basic-pitch/model-weights.js"),
    ]);
    let backend = false;
    try { backend = await tf.setBackend("webgl"); } catch { /* no WebGL: the processor is used */ }
    if (!backend) await tf.setBackend("cpu");
    await tf.ready();
    const bin = bytesOf(weights);
    const model = await loadGraphModel(tf.io.fromMemory({
      modelTopology: json.modelTopology,
      weightSpecs: json.weightsManifest[0].weights,
      weightData: bin.buffer,
      format: json.format,
      generatedBy: json.generatedBy,
      convertedBy: json.convertedBy,
    }));
    return { tf, model };
  } catch (e) {
    throw new PitchError("load", `The note model could not be loaded: ${e?.message ?? e}`);
  }
}

/** Releases the model and its tensors (called after the idle time, and available to the page). */
export async function unload() {
  clearTimeout(idle);
  const p = loaded;
  loaded = null;
  if (!p) return;
  try {
    const { model } = await p;
    model.dispose();
  } catch { /* it never opened */ }
}

/**
 * Notes from a hum, a whistle or any short melody.
 *
 * @param samples - Mono samples.
 * @param rate - Their rate in Hz.
 * @param options - `guard` (async function: a text when work must not start, such as while a game runs, else nothing), `onProgress` (0-1), `signal` (AbortSignal), and any extraction setting of pitch-notes.js.
 * @returns Notes { start, end, midi, amp } in seconds from the start of `samples`.
 * @throws PitchError with a code.
 */
export async function humToNotes(samples, rate, options = {}) {
  const { guard, onProgress, signal, ...settings } = options;
  if (samples.length / rate > MAX_SECONDS) throw new PitchError("tooLong", `Longer than ${MAX_SECONDS} seconds.`);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 0.005) throw new PitchError("silent", "There is no sound in this stretch.");
  const check = async () => {
    if (signal?.aborted) throw new PitchError("aborted", "Stopped.");
    const why = guard ? await guard() : "";
    if (why) throw new PitchError("blocked", String(why));
  };
  await check();
  clearTimeout(idle);
  loaded ??= open();
  let ready;
  try { ready = await loaded; } catch (e) { loaded = null; throw e; }
  try {
    const audio = toModelRate(samples, rate), wins = frameWindows(audio), outs = [];
    for (let w = 0; w < wins.length; w++) {
      await check();
      onProgress?.(w / wins.length);
      outs.push(await runWindow(ready, wins[w]));
      await new Promise((r) => setTimeout(r, 0)); // let the page draw the progress
    }
    onProgress?.(1);
    const frames = assembleFrames(outs.map((o) => o.frames), audio.length);
    const onsets = assembleFrames(outs.map((o) => o.onsets), audio.length);
    return extractNotes(frames, onsets, settings);
  } finally {
    idle = setTimeout(() => void unload(), IDLE_MS);
  }
}

/** One window through the model; when WebGL fails once (a lost context), the processor takes over and retries. */
async function runWindow(ready, win) {
  const { tf, model } = ready;
  const run = async () => {
    const input = tf.tensor(win, [1, MODEL.window, 1]);
    let out = [];
    try {
      out = model.execute(input, OUTPUTS);
      // Off the page (hum-worker.js) the reading blocks: it holds nothing up there, and the WebGL backend's
      // waiting read never came back inside a worker (seen in headless Chromium).
      const [f, o] = typeof window === "undefined" ? out.map((t) => t.arraySync()) : await Promise.all(out.map((t) => t.array()));
      return { frames: cleanActivations(f[0]), onsets: cleanActivations(o[0]) };
    } finally {
      input.dispose();
      out.forEach((t) => t.dispose());
    }
  };
  try {
    return await run();
  } catch (e) {
    if (String(e?.message).includes("wrong shape")) throw new PitchError("output", e.message);
    if (tf.getBackend() !== "webgl") throw new PitchError("load", `The note model failed: ${e?.message ?? e}`);
    await tf.setBackend("cpu");
    return run();
  }
}
