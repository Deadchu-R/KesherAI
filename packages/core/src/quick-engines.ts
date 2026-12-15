/**
 * The quick-answer models' own engines (kesher_ask and POST /v1/ask, quick-ask.ts; Roee 14.12): one on the graphics
 * card and one on the processor, each its own llama.cpp server, so a translation or a chat helper loaded beside the
 * main model never pushes a game's model out mid-game. Nothing loads at start: {@link QuickEngines.ensure} loads the
 * asked file on the first ask, and the graphics card guard unloads it after its idle minutes (server.ts).
 */
import type { ProviderRegistry } from "@kesher/providers";
import { type GpuPlan } from "./gpus.js";
import { LlamaEngine, freePort } from "./llamacpp.js";

/** Where a quick-answer model runs. */
export type QuickDevice = "gpu" | "cpu";
export const QUICK_DEVICES: readonly QuickDevice[] = ["gpu", "cpu"];

/** The registry provider of each device's engine (ids look like `quick-gpu/Qwen3.5-9B-UD-Q4_K_XL`). */
export const QUICK_PROVIDER: Record<QuickDevice, string> = { gpu: "quick-gpu", cpu: "quick-cpu" };

/** Context per ask (tokens): a player's notebook, the rules and the day's history. */
export const QUICK_CTX = 32768;

/**
 * The llama-server arguments of a device.
 *
 * @param device - Graphics card or processor.
 * @param parallel - Asks answered at once.
 * @param threads - Processor threads (processor only).
 * @returns The arguments (context for every slot, all layers on the card or none).
 */
export function quickArgs(device: QuickDevice, parallel: number, threads: number): string[] {
  const ctx = ["-c", String(QUICK_CTX * parallel)];
  // On the processor: no layer on the card, a low priority, and half the threads, so the PC stays usable.
  return device === "gpu" ? ["-ngl", "99", ...ctx] : ["-ngl", "0", "--prio", "-1", "-t", String(Math.max(1, threads)), ...ctx];
}

/**
 * The model id a loaded file gets on a device.
 *
 * @param device - Where it runs.
 * @param modelPath - The GGUF file.
 * @returns `quick-gpu/<name>` or `quick-cpu/<name>`.
 */
export function quickModelId(device: QuickDevice, modelPath: string): string {
  return `${QUICK_PROVIDER[device]}/${(modelPath.split(/[\\/]/).pop() ?? modelPath).replace(/\.gguf$/i, "").replace(/\s+/g, "-")}`;
}

/** One device's engine and what it holds. */
interface Slot {
  engine: LlamaEngine;
  path: string;
  parallel: number;
}

/**
 * The two engines (graphics card, processor), each loaded only when an ask needs it.
 */
export class QuickEngines {
  private readonly slots = new Map<QuickDevice, Slot>();
  private readonly tails = new Map<QuickDevice, Promise<unknown>>();

  /**
   * @param deps.dir - The engines folder.
   * @param deps.binary - llama-server (undefined until the engine is installed).
   * @param deps.version - Its build tag.
   * @param deps.threads - Processor threads for the processor engine.
   * @param deps.gpuPlan - How the card fits a model (the main engine's).
   * @param deps.registry - Where each engine is offered as a provider.
   * @param deps.log - One line to the app's log.
   */
  constructor(private readonly deps: { dir: string; binary: () => string | undefined; version?: string; threads: () => number; gpuPlan?: (modelPath: string) => Promise<GpuPlan>; registry: ProviderRegistry; log?: (line: string) => void }) {}

  /** Runs `work` after the device's earlier loads (one load at a time per device). */
  private locked<T>(device: QuickDevice, work: () => Promise<T>): Promise<T> {
    const run = (this.tails.get(device) ?? Promise.resolve()).then(work, work);
    this.tails.set(device, run.catch(() => undefined));
    return run;
  }

  /**
   * The model id to ask, loading the file on the device first when it is not the one there (the one there is
   * unloaded). With `parallel` > 1 and no room for it, it loads one at a time instead.
   *
   * @param device - Graphics card or processor.
   * @param modelPath - A GGUF file the caller already checked (KesherAI lists it).
   * @param parallel - Asks at once (the processor always takes one).
   * @returns The model id.
   */
  ensure(device: QuickDevice, modelPath: string, parallel: number): Promise<string> {
    return this.locked(device, async () => {
      const cur = this.slots.get(device);
      if (cur && cur.path.toLowerCase() === modelPath.toLowerCase() && cur.engine.status().running && cur.engine.status().modelPath) return quickModelId(device, modelPath);
      await this.stopNow(device);
      const binary = this.deps.binary();
      if (!binary) throw new Error("Install the engine first (Models → Chat).");
      const want = device === "cpu" ? 1 : Math.max(1, parallel);
      const start = async (n: number): Promise<Slot> => {
        const engine = new LlamaEngine({ label: `quick answers (${device === "gpu" ? "graphics card" : "processor"})`, dir: this.deps.dir, binaryPath: binary, ...(this.deps.version ? { version: this.deps.version } : {}), port: await freePort(), args: quickArgs(device, n, this.deps.threads()), parallel: n, ...(device === "gpu" && this.deps.gpuPlan ? { gpuPlan: this.deps.gpuPlan } : {}) });
        try {
          await engine.load(modelPath, { kind: "request", by: "quick answers" });
        } catch (e) {
          await engine.stop("unloaded").catch(() => undefined);
          throw e;
        }
        return { engine, path: modelPath, parallel: n };
      };
      let slot: Slot;
      try {
        slot = await start(want);
      } catch (e) {
        if (want <= 1) throw e;
        this.deps.log?.(`${want} at once did not load on the ${device} (${(e as Error).message.slice(0, 120)}); one at a time`);
        slot = await start(1);
      }
      this.slots.set(device, slot);
      const provider = QUICK_PROVIDER[device];
      this.deps.registry.remove(provider);
      this.deps.registry.add({ id: provider, type: "openai-compatible", name: `KesherAI quick answers (${device === "gpu" ? "graphics card" : "processor"})`, location: "local", baseUrl: slot.engine.baseUrl, apiKey: slot.engine.apiKey, options: { llamaCpp: { slots: () => slot.engine.slots() } } });
      return quickModelId(device, modelPath);
    });
  }

  /**
   * @param device - Graphics card or processor.
   * @returns The file loaded there and how many it answers at once; undefined while nothing is loaded.
   */
  loaded(device: QuickDevice): { path: string; slots: number } | undefined {
    const s = this.slots.get(device);
    const st = s?.engine.status();
    return s && st?.running && st.modelPath ? { path: s.path, slots: Math.max(1, s.engine.slots()) } : undefined;
  }

  /** Unloads a device's model now (the guard's idle unload, a game). */
  private async stopNow(device: QuickDevice): Promise<void> {
    const s = this.slots.get(device);
    this.slots.delete(device);
    this.deps.registry.remove(QUICK_PROVIDER[device]);
    await s?.engine.stop("unloaded").catch(() => undefined);
  }

  /**
   * Unloads a device's model, after a load that is under way.
   *
   * @param device - Graphics card or processor.
   */
  stop(device: QuickDevice): Promise<void> {
    return this.locked(device, () => this.stopNow(device));
  }
}
