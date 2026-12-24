/**
 * Windows' power state and graphics card readings from kesherd (`port/sensors.rs`), which asks Windows directly: no
 * PowerShell or `typeperf` started. Only with `kesherd.enabled` (off by default); on anything but a readable answer the
 * app reads them its own way as before.
 */
import { setWindowsGpuSource } from "@kesher/downloads";
import { setWindowsPowerSource, type PowerReading } from "./device-profile.js";
import { askKesherdFor } from "./kesherd-port.js";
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
 * The three readings, asked from kesherd.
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
  };
}

/**
 * Makes the power and graphics card list readings ask kesherd first.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @returns The same readings (the GPU watch takes the counters from here).
 */
export function useKesherdSensors(s: Pick<KesherServices, "config" | "paths" | "kesherd">): ReturnType<typeof sensorSources> {
  const sources = sensorSources((path) => askKesherdFor(path, s));
  setWindowsPowerSource(sources.power);
  setWindowsGpuSource(sources.gpuList);
  return sources;
}
