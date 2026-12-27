/**
 * A calibration's llama-bench run, started in kesherd (K62, part; D5, docs/KESHERD.md). kesherd builds the command
 * line itself. When it starts no run (off, not running, a model it may not use), the app measures as before. Once a
 * run has started, or may have, the app never measures the same thing a second time on its own: a lost run is an error.
 */
import { askKesherdFor } from "./kesherd-port.js";
import { startKesherdRun } from "./kesherd-start.js";
import type { KesherServices } from "./services.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd" | "engine">;

/** Follows of 4 s each: a little over kesherd's own 15 minutes. */
const MAX_FOLLOWS = 240;

/** A run kesherd started and the app can no longer follow: its program may still be running. */
export class LostBench extends Error {}

async function ask(path: string, s: Services, body?: unknown): Promise<{ run?: unknown; state?: unknown; bench?: { code?: unknown; stdout?: unknown } } | undefined> {
  const text = await askKesherdFor(path, s, undefined, body === undefined ? undefined : { method: "POST", body });
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * {@link import("./llamacpp.js").LlamaEngine.bench}, run in kesherd when it may be.
 *
 * @param s - The services.
 * @param modelPath - The GGUF file.
 * @param kv - Context memory type.
 * @param depths - Tokens already in the context.
 * @param signal - Stops it.
 * @returns llama-bench's JSON output.
 * @throws Error as the app's own run: stopped, or llama-bench failed.
 */
export async function benchWithKesherd(s: Services, modelPath: string, kv: "f16" | "q8_0", depths: number[], signal?: AbortSignal): Promise<string> {
  const binary = s.engine.status().binaryPath;
  // kesherd runs the engine the settings name; any other one is the app's to run.
  const same = s.config.kesherd?.enabled === true && !!binary && binary === s.config.engines.llamaServerPath;
  const run = same && !signal?.aborted ? await startKesherdRun(s, { kind: "calibrate-bench", model: modelPath, kv, depths }) : "refused";
  if (run === "refused") return s.engine.bench(modelPath, kv, depths, signal);
  if (run === "busy") throw new LostBench("A measurement is already at work in kesherd. Try again when it ends.");
  if (run === "lost") throw new LostBench("kesherd did not say whether the measurement started. Try again.");
  const cancel = () => void ask("/v1/runs/cancel", s, { run });
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (let i = 0; i < MAX_FOLLOWS; i++) {
      // After a stop this still waits for the program's end, so the chat model is not loaded beside it.
      const at = await ask(`/v1/runs?run=${run}&wait=4`, s);
      if (at?.state === "running") continue;
      if (signal?.aborted) throw new Error("Stopped.");
      const { code, stdout } = at?.bench ?? {};
      if (at?.state !== "done" || typeof stdout !== "string") break;
      if (code !== 0 && !stdout.includes("[")) throw new Error(`llama-bench stopped (code ${String(code)}); the setup may not fit in memory.`);
      return stdout;
    }
    cancel();
    throw new LostBench("The measurement was lost in kesherd. Try again.");
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
