/**
 * Windows' power state, graphics card readings, program list, full-screen app and open Unity editors from kesherd (`port/sensors.rs`,
 * `port/pc_watch.rs`), which asks Windows directly: no PowerShell or `typeperf` started. Only with `kesherd.enabled` (off by default); on anything but a readable answer the
 * app reads them its own way as before.
 */
import { setWindowsGpuSource } from "@kesher/downloads";
import { setWindowsPowerSource, type PowerReading } from "./device-profile.js";
import { setWindowsFullscreenSource } from "./heavy-app.js";
import type { RunningProgram } from "./inbox-busy.js";
import { setWindowsDrivesSource } from "./drives.js";
import { setWindowsLlamaSource } from "./llama-procs.js";
import { setSmiSource, type SmiSource } from "./smi-source.js";
import { askKesherdFor } from "./kesherd-port.js";
import { setProgramSource } from "./program-source.js";
import { setUnitySource, type UnityProcesses } from "./unity-running.js";
import type { KesherServices } from "./services.js";

/** Asks kesherd for a path; undefined when the app must read it itself. */
export type SensorAsk = (path: string) => Promise<string | undefined>;

/** An answer's JSON; undefined when there is none or it cannot be read. */
async function json(ask: SensorAsk, path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse((await ask(path)) ?? "");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The readings, asked from kesherd.
 *
 * @param ask - How to ask.
 * @returns Each resolves undefined when the app must read it itself.
 */
export function sensorSources(ask: SensorAsk) {
  const text = async (path: string, key: string) => {
    const v = (await json(ask, path))?.[key];
    return typeof v === "string" ? v : undefined;
  };
  return {
    /** The battery and power source. */
    power: async (): Promise<PowerReading | undefined> => {
      const v = await json(ask, "/api/pc/power");
      if (typeof v?.battery !== "boolean") return undefined;
      return { battery: v.battery, ...(v.power === "ac" || v.power === "battery" ? { power: v.power } : {}) };
    },
    /** The display adapters, as the registry script's lines. */
    gpuList: () => text("/api/pc/gpu-list", "lines"),
    /** The GPU counters, as `typeperf`'s CSV. */
    gpuCounters: () => text("/api/pc/gpu-counters", "csv"),
    /** The foreground app that covers its screen (`""`: none does). */
    fullscreen: () => text("/api/pc/fullscreen", "app"),
    /** The running programs; undefined for an empty or odd list. */
    programs: async (): Promise<RunningProgram[] | undefined> => {
      const list = (await json(ask, "/api/pc/programs"))?.programs;
      if (!Array.isArray(list) || !list.length) return undefined;
      const ok = list.every((p) => p && typeof p === "object" && typeof (p as RunningProgram).name === "string" && ["pid", "cpuSec", "ramMb"].every((k) => ["number", "undefined"].includes(typeof (p as Record<string, unknown>)[k])) && ["string", "undefined"].includes(typeof (p as RunningProgram).path));
      return ok ? (list as RunningProgram[]) : undefined;
    },
    /** The llama-server processes, as `parseWinProcs` reads them. */
    llamaServers: async (): Promise<string | undefined> => {
      const list = (await json(ask, "/api/pc/llama-servers"))?.servers;
      return Array.isArray(list) && list.every((p) => p && Number.isInteger(p.ProcessId) && typeof p.CommandLine === "string") ? JSON.stringify(list) : undefined;
    },
    /** What `nvidia-smi` printed for one of its four readings. */
    smi: (query: Parameters<SmiSource>[0]): Promise<string | undefined> => text(`/api/pc/smi?query=${query}`, "out"),
    /** The drives, as `parseWinDrivesJson` reads them. */
    drives: async (): Promise<string | undefined> => {
      const list = (await json(ask, "/api/pc/drives"))?.drives;
      return Array.isArray(list) && list.length && list.every((d) => d && typeof d.DeviceID === "string" && typeof d.DriveType === "number") ? JSON.stringify(list) : undefined;
    },
    /** The open Unity editors' projects. */
    unityEditors: async (): Promise<UnityProcesses | undefined> => {
      const v = await json(ask, "/api/pc/unity-editors");
      if (!Array.isArray(v?.projects) || !v.projects.every((p) => typeof p === "string") || typeof v.unnamed !== "boolean") return undefined;
      return { projects: v.projects as string[], unnamed: v.unnamed };
    },
  };
}

/**
 * Makes the power, graphics card list, program list and full-screen readings ask kesherd first.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns The same readings (the GPU watch takes the counters from here).
 */
export function useKesherdSensors(s: Pick<KesherServices, "config" | "paths" | "kesherd">): ReturnType<typeof sensorSources> {
  // An `nvidia-smi` reading may take its whole 5 seconds in kesherd.
  const sources = sensorSources((path) => askKesherdFor(path, s, undefined, undefined, path.startsWith("/api/pc/smi") ? 6000 : undefined));
  setWindowsPowerSource(sources.power);
  setWindowsGpuSource(sources.gpuList);
  setProgramSource(sources.programs);
  setWindowsLlamaSource(sources.llamaServers);
  setSmiSource(sources.smi);
  setWindowsDrivesSource(sources.drives);
  setUnitySource(sources.unityEditors);
  setWindowsFullscreenSource(sources.fullscreen);
  return sources;
}
