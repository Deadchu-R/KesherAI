/**
 * Makes the chat gate (gate/chat-gate.ts) from the server's parts: its model is the CPU pool's gate role (or the chat
 * role when it is the same file), the PC side comes from the GPU guard, the heavy-job gate and the light profile, and
 * the live translator is KesherAI's translator. Kept apart from server.ts so that file stays a list of parts.
 */
import { basename } from "node:path";
import { statSync } from "node:fs";
import type { GateText } from "@kesher/shared";
import type { KesherConfig } from "../config.js";
import type { GpuGuard } from "../gpu-guard.js";
import { heavyGate } from "../heavy-gate.js";
import type { Translator } from "../translate.js";
import { ChatGate } from "../gate/chat-gate.js";
import { GateStore } from "../gate/gate-store.js";
import { quantFactor } from "../gate/manifest.js";
import type { AskJson } from "../tool-router.js";
import { CPU_PROVIDER, type CpuModels } from "./build-cpu-pool.js";

/** The longest JSON answer the gate's model may write (tokens): an answer of a few sentences, or a plan. */
const GATE_MAX_TOKENS = 900;

/**
 * Builds the gate.
 *
 * @param p.config - The settings (`gate`).
 * @param p.cpu - The CPU pool.
 * @param p.guard - The GPU guard (free memory, a hot card, the computer's limits, unloading).
 * @param p.engine - The main engine's state (its loaded file, for the memory KesherAI could free).
 * @param p.lightProfile - The heavy-app watch (a game or a heavy program running).
 * @param p.translator - KesherAI's translator.
 * @param p.scheduledFile - Where plan steps scheduled for later are kept (gate-scheduled.json).
 * @param p.log - Logs a line.
 * @returns The gate.
 */
export function buildGate(p: {
  config: KesherConfig;
  cpu: CpuModels;
  guard: Pick<GpuGuard, "status" | "unloadLoaded" | "unloadProvider">;
  engine: () => { running: boolean; modelPath?: string | undefined };
  lightProfile: () => { pausesInbox(): string[] } | undefined;
  translator: () => Translator | undefined;
  scheduledFile: string;
  log: (line: string) => void;
}): ChatGate {
  const ask: AskJson = async (system, user, schema, signal) => {
    const role = await p.cpu.gateRole();
    if (!role) throw new Error("The gate has no model on this computer.");
    return p.cpu.complete(role, [{ role: "system", content: system }, { role: "user", content: user }], { temperature: 0, maxTokens: GATE_MAX_TOKENS, schema }, signal);
  };
  const line = (he: string, en: string): GateText => ({ he, en });
  return new ChatGate({
    settings: () => p.config.gate,
    // `force`: a chat in gate mode asks while the global setting is off.
    ask: (force) => ((force || p.config.gate.on) && p.cpu.enabled() ? ask : undefined),
    modelName: async () => (await p.cpu.gateFile())?.replace(/\.gguf$/i, ""),
    modelId: () => `${CPU_PROVIDER}/gate`,
    store: new GateStore(p.scheduledFile),
    paused: () => {
      const st = p.cpu.pool.status();
      // The full game mode holds it unless the light profile keeps the chat on the small model.
      return (st.stopped && !st.keep.includes("gate")) || st.throttle === "pause";
    },
    // The role it runs on (the chat role's copy when it is the same file): loaded, busy, or not loaded yet.
    modelState: async () => {
      const role = await p.cpu.gateRole();
      return role ? p.cpu.pool.modelState(role) : "unloaded";
    },
    warm: async (needed) => {
      // Only a message that waits for it loads it, unless "Keep models loaded" is on (Roee, 7.12).
      if (!needed && !p.config.cpuPool.keepLoaded) return false;
      const role = await p.cpu.gateRole();
      if (!role) throw new Error("The gate has no model on this computer.");
      await p.cpu.pool.warm(role);
      return true;
    },
    translate: async (sentence, signal) => {
      const t = p.translator();
      if (!t) throw new Error("No translator.");
      return (await t.translate(sentence, "he", { signal })).text;
    },
    pc: {
      gate: heavyGate,
      busy: async () => {
        const apps = p.lightProfile()?.pausesInbox() ?? [];
        // A game or heavy app is "soft": a smaller model that fits the free memory may still go beside it.
        if (apps.length) return { ...line(`${apps.join(", ")} פועל`, `${apps.join(", ")} is running`), soft: true };
        const g = p.guard.status();
        if (g.standby) return line("העורך במצב Play", "the editor is in Play");
        if (g.cooling) return line("כרטיס המסך חם מדי", "the graphics card is too hot");
        if (g.paused) return line("עבודה מקומית מושהית", "local work is paused");
        if (g.systemHold) return line(g.systemHoldHe ?? g.systemHold, g.systemHold);
        return undefined;
      },
      freeVramMb: async () => {
        const cards = p.guard.status().cards;
        if (!cards.length) return undefined;
        return Math.max(...cards.map((c) => (c.memTotal - c.memUsed) / 1024 ** 2));
      },
      // The main model's file is the memory KesherAI could free (ComfyUI's share is not known until it reports it).
      ownVramMb: async () => {
        const st = p.engine();
        if (!st.running || !st.modelPath) return 0;
        try {
          return (statSync(st.modelPath).size / 1024 ** 2) * quantFactor(basename(st.modelPath));
        } catch {
          return 0;
        }
      },
      freeOwn: async () => void (await p.guard.unloadLoaded()),
      unloadMedia: async () => {
        await p.guard.unloadProvider("comfyui");
        await p.guard.unloadProvider("sdcpp");
      },
      unloadMain: async () => void (await p.guard.unloadProvider("llamacpp")),
    },
    log: p.log,
  });
}
