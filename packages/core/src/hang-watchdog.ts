/**
 * For a test file that hangs only on CI: a second thread keeps the file's last steps and, when no new one comes for a
 * while, writes them with where the main thread is. It still can when the main thread is blocked.
 */
import { Worker } from "node:worker_threads";

/** What {@link hangWatchdog} reports and when. */
export interface HangWatchdogOptions {
  /** Names the report. */
  label: string;
  /** No new step for this long is a hang (default 90 s). */
  quietMs?: number;
  /** How often that is looked at (default 5 s). */
  checkMs?: number;
  /** How long the main thread has to show its stack before it counts as blocked in a native call (default 30 s). */
  answerMs?: number;
  /** Append the report to this file (default: stderr). */
  out?: string;
}

const WORKER = `const { parentPort, workerData } = require("node:worker_threads");
const { appendFileSync, writeSync } = require("node:fs");
const inspector = require("node:inspector");
const { label, quietMs, checkMs, answerMs, out, writing } = workerData;
const emit = (text) => out ? appendFileSync(out, text) : writeSync(2, text);
const inWrite = new Int32Array(writing);
const steps = [];
let last = Date.now(), alive = "none", told = false;
parentPort.on("message", (m) => {
  if (m.alive) return void (alive = new Date().toISOString() + " " + m.alive);
  last = Date.now(); told = false;
  steps.push(new Date().toISOString() + " " + m.step);
  if (steps.length > 40) steps.shift();
});
// The debugger interrupts running JavaScript, so this also answers from a loop that never yields.
function mainStack() {
  return new Promise((done) => {
    const session = new inspector.Session();
    let timer;
    // Written first: leaving the session waits for a blocked main thread, so it is never done in that case.
    const end = (text, leave) => {
      clearTimeout(timer);
      done(text);
      if (leave) setTimeout(() => { try { session.post("Debugger.resume"); session.disconnect(); } catch {} }, 0);
    };
    try { session.connectToMainThread(); } catch (e) { return void done("not read: " + e.message); }
    timer = setTimeout(() => end("none: no JavaScript ran for " + answerMs + " ms, so it is blocked inside a native call", false), answerMs);
    const urls = new Map();
    session.on("Debugger.scriptParsed", ({ params }) => urls.set(params.scriptId, params.url));
    session.on("Debugger.paused", ({ params }) => end(params.callFrames.slice(0, 20).map((f) =>
      "\\n  at " + (f.functionName || "(anonymous)") + " (" + (f.url || urls.get(f.location.scriptId) || "?") + ":" + (f.location.lineNumber + 1) + ":" + (f.location.columnNumber + 1) + ")").join(""), true));
    session.post("Debugger.enable", () => session.post("Debugger.pause"));
  });
}
setInterval(async () => {
  if (told || Date.now() - last < quietMs) return;
  told = true;
  const head = "[" + label + " hang] ";
  emit(head + "no step for " + Math.round((Date.now() - last) / 1000) + " s. Last alive: " + alive + "\\n" + steps.join("\\n") + "\\n");
  if (Atomics.load(inWrite, 0)) emit(head + "the main thread is inside process.stdout.write\\n");
  const cpu = process.cpuUsage();
  const from = Date.now();
  await new Promise((ok) => setTimeout(ok, Math.min(1000, checkMs)));
  const used = process.cpuUsage(cpu);
  emit(head + "CPU used by the process: " + Math.round((used.user + used.system) / 10 / (Date.now() - from)) + "% of one core (near 0: waiting, not looping)\\n");
  emit(head + "main thread stack: " + await mainStack() + "\\n");
}, checkMs);`;

/**
 * Starts the watching thread. It does not keep the process alive.
 *
 * @param o - The label and times.
 * @returns `step` notes progress, `markWrites` lets the report say the thread is inside a stream's write (a blocking
 *   pipe can stop it there), `stop` ends the thread.
 */
export function hangWatchdog(o: HangWatchdogOptions): { step: (text: string) => void; markWrites: (stream: { write: (...args: never[]) => unknown }) => void; stop: () => Promise<void> } {
  const writing = new SharedArrayBuffer(4);
  const inWrite = new Int32Array(writing);
  const worker = new Worker(WORKER, { eval: true, execArgv: [], workerData: { label: o.label, quietMs: o.quietMs ?? 90_000, checkMs: o.checkMs ?? 5000, answerMs: o.answerMs ?? 30_000, out: o.out, writing } });
  worker.unref();
  const alive = setInterval(() => worker.postMessage({ alive: process.getActiveResourcesInfo().join(",") }), o.checkMs ?? 5000).unref();
  return {
    step: (text) => worker.postMessage({ step: text }),
    markWrites: (stream) => {
      const write = stream.write.bind(stream) as (...args: unknown[]) => unknown;
      stream.write = (...args: unknown[]) => {
        Atomics.add(inWrite, 0, 1);
        try {
          return write(...args);
        } finally {
          Atomics.sub(inWrite, 0, 1);
        }
      };
    },
    stop: async () => {
      clearInterval(alive);
      await worker.terminate();
    },
  };
}
