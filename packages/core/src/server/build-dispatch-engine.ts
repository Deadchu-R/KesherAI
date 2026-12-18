/**
 * The dispatcher's small model (D3, dispatch-ask.ts), made from the real llama.cpp: its own CPU-only instance
 * (`-ngl 0`, like the run watchdog's) of a GGUF file the user chose, with the threads from Settings. It is started by the
 * first question (which then falls back to the plain scorer while it loads) and stopped after a few idle minutes, so it
 * costs nothing while the dispatcher does not use it. It never touches the main model or the GPU.
 *
 * One copy of the 2B (WORK_LIST "task-watch model = the dispatcher/watchdog model"): when the file the dispatcher names
 * is the one the CPU pool already serves for a role (the run watchdog's router model, the task chat's or the gate's),
 * its questions go through that role's copy in the pool (router mode) instead of a second llama-server holding the
 * same gigabytes. Its own instance is only for a file no pool role uses.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { platform } from "node:os";
import { promisify } from "node:util";
import type { KesherConfig } from "../config.js";
import { LlamaEngine, freePort } from "../llamacpp.js";
import { engineAsk, type AskJson } from "../tool-router.js";

/**
 * Context for the dispatcher's CPU model. Its prompts are a few hundred tokens; without a size llama-server reserves
 * the model's whole trained context (measured on the PC 29.11: Qwen3.5 2B took 4 GB of memory).
 */
const DISPATCH_CTX = 4096;

const run = promisify(execFile);

/** Minutes the model stays loaded after its last question. */
const IDLE_MINUTES = 10;
/** The most tokens one answer may have (the pick and a Hebrew and an English line). */
const ANSWER_TOKENS = 160;

/** What the task inbox needs from the dispatcher's model. */
export interface DispatchEngine {
  /**
   * The JSON call for a model; the first call starts the model (and waits for it, within its own signal).
   *
   * @param model - A GGUF file name in the models folder.
   * @param threads - Processor threads.
   * @returns The call, or undefined when the engine is not installed or the file is not on this computer.
   */
  ask(model: string, threads: number): Promise<AskJson | undefined>;
  /** The loaded engine's peak memory in MB (Windows: the working set's peak; Linux: VmHWM), when it can be read. */
  peakRssMb(): Promise<number | undefined>;
  /** Unloads the model. */
  stop(): Promise<void>;
  /** The pool role serving the dispatcher's questions now (shared copy), or undefined for its own instance / none. */
  sharedRole(): string | undefined;
}

/** What the dispatcher needs from the CPU pool to share a role's copy of the same model file. */
export interface SharedCpuModel {
  /**
   * The pool role whose model is this file, when the pool is on and serves it.
   *
   * @param file - The model's full path.
   */
  roleFor(file: string): Promise<string | undefined>;
  /**
   * A completion on that role through the pool's queue, held to the schema.
   *
   * @param role - A role from {@link roleFor}.
   */
  complete(role: string, messages: Array<{ role: "system" | "user"; content: string }>, o: { maxTokens: number; temperature: number; schema: Record<string, unknown> }, signal: AbortSignal): Promise<string>;
}

/**
 * An engine process's peak memory.
 *
 * @param pid - The process id.
 * @returns MB, or undefined when the platform gives no reading.
 */
export async function peakRssOf(pid: number): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (platform() === "win32") {
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).PeakWorkingSet64`], { timeout: 5000, windowsHide: true });
    const bytes = Number(stdout.trim());
    return Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1024 ** 2) : undefined;
  }
  const kb = /^VmHWM:\s+(\d+)/m.exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1];
  return kb ? Math.round(Number(kb) / 1024) : undefined;
}

/**
 * @param p.dir - The engines folder.
 * @param p.config - The settings (the engine's version).
 * @param p.binary - The main engine's llama-server (undefined until installed).
 * @param p.resolve - A model file name to its path on this computer.
 * @param p.log - Logs a line.
 * @param p.make - Makes the engine (tests; default a real CPU-only llama-server on a free port).
 * @param p.shared - The CPU pool, to use a role's copy when it is the same file (see the file's note).
 * @param p.quiet - True in the minutes after KesherAI starts: no model is loaded for a dispatch decision then (no
 *   model loads at start, Roee 18.12); the plain scorer decides alone.
 */
export function buildDispatchEngine(p: { dir: string; config: KesherConfig; binary: () => string | undefined; resolve: (model: string) => Promise<string | undefined>; log: (line: string) => void; make?: (binaryPath: string, threads: number) => Promise<LlamaEngine>; shared?: () => SharedCpuModel | undefined; quiet?: () => boolean }): DispatchEngine {
  const make = p.make ?? (async (binaryPath: string, threads: number) => new LlamaEngine({ label: "task dispatcher", dir: p.dir, binaryPath, ...(p.config.engines.llamaVersion ? { version: p.config.engines.llamaVersion } : {}), port: await freePort(), args: ["-ngl", "0", "--threads", String(threads), "--ctx-size", String(DISPATCH_CTX)], parallel: 1, ramCache: false }));
  let cur: { key: string; engine: LlamaEngine; loading: Promise<void>; idle?: NodeJS.Timeout } | undefined;
  // The pool role answering now when the file is shared (for the measure's report and the settings card).
  let sharedRole: string | undefined;
  // One model switch at a time: two questions for different models at once (a measure while a task is assigned) each
  // started an engine, and the first was never stopped (a llama-server left holding gigabytes until KesherAI closed).
  let switching: Promise<void> = Promise.resolve();
  const drop = async (): Promise<void> => {
    const c = cur;
    cur = undefined;
    if (c?.idle) clearTimeout(c.idle);
    await c?.engine.stop("dispatcher idle").catch(() => undefined);
  };
  const touch = (c: NonNullable<typeof cur>): void => {
    if (c.idle) clearTimeout(c.idle);
    c.idle = setTimeout(() => void drop(), IDLE_MINUTES * 60_000);
    c.idle.unref?.();
  };
  return {
    async ask(model, threads) {
      const binaryPath = p.binary();
      if (p.quiet?.() && !cur) return undefined;
      const file = binaryPath ? await p.resolve(model) : undefined;
      if (!binaryPath || !file) return undefined;
      const pool = p.shared?.();
      const role = pool ? await pool.roleFor(file).catch(() => undefined) : undefined;
      if (pool && role) {
        // The pool already serves this file: no second copy (an own instance left from before is stopped).
        if (sharedRole !== role) p.log(`dispatcher model: shared with the CPU pool's ${role} role`);
        sharedRole = role;
        await drop();
        return (system, user, schema, signal) =>
          pool.complete(role, [{ role: "system", content: system }, { role: "user", content: user }], { maxTokens: ANSWER_TOKENS, temperature: 0, schema }, signal);
      }
      sharedRole = undefined;
      const key = `${file}|${threads}`;
      const before = switching;
      let release!: () => void;
      switching = new Promise<void>((r) => (release = r));
      let c: NonNullable<typeof cur>;
      try {
        await before;
        if (cur?.key !== key) {
          await drop();
          const engine = await make(binaryPath, threads);
          const loading = engine.load(file, { kind: "request", by: "the task dispatcher" }).catch((e) => {
            p.log(`dispatcher model: ${e instanceof Error ? e.message : String(e)}`);
            if (cur?.engine === engine) cur = undefined;
            throw e;
          });
          loading.catch(() => undefined);
          cur = { key, engine, loading };
        }
        c = cur!;
      } finally {
        release();
      }
      return async (system, user, schema, signal) => {
        // The first question waits for the model to load, but never past its own budget (the caller falls back).
        await Promise.race([c.loading, new Promise<never>((_, no) => (signal.aborted ? no(new Error("aborted")) : signal.addEventListener("abort", () => no(new Error("aborted")), { once: true })))]);
        touch(c);
        const call = engineAsk({ baseUrl: () => c.engine.baseUrl, apiKey: c.engine.apiKey, ready: () => c.engine.status().running, maxTokens: ANSWER_TOKENS });
        if (!call) throw new Error("The dispatcher's model is not loaded.");
        return call(system, user, schema, signal);
      };
    },
    async peakRssMb() {
      const pid = cur?.engine.pid;
      return pid ? peakRssOf(pid).catch(() => undefined) : undefined;
    },
    stop: drop,
    sharedRole: () => sharedRole,
  };
}
