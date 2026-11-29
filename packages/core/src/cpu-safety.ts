/**
 * The processor's safe defaults (Roee, 29.11): limits that slow, then stop, local work before the computer suffers, and
 * the CPU models kept on the second CCD of a two-CCD X3D chip so games keep the cache cores.
 */
import { CPU_SAFE, type GuardConfig } from "./gpu-guard.js";

/** The parts of the config the migration touches. */
export interface CpuSafetyConfig {
  guard: Pick<GuardConfig, "maxCpuPercent" | "maxCpuTemp" | "resumeCpuTemp">;
  cpuPool: { pinCcd?: boolean };
}

/**
 * Moves saved settings from the old "no limit" defaults to the safe ones, once (the guard's `resumeCpuTemp` being set marks
 * it as done): a limit of 0 becomes the safe value, a limit someone chose stays; an explicit "do not pin" becomes automatic.
 *
 * @param c - The config (changed in place).
 * @returns Whether anything changed.
 */
export function migrateCpuSafety(c: CpuSafetyConfig): boolean {
  if (c.guard.resumeCpuTemp !== undefined) return false;
  if (!c.guard.maxCpuPercent) c.guard.maxCpuPercent = CPU_SAFE.maxCpuPercent;
  if (!c.guard.maxCpuTemp) c.guard.maxCpuTemp = CPU_SAFE.maxCpuTemp;
  c.guard.resumeCpuTemp = Math.min(CPU_SAFE.resumeCpuTemp, c.guard.maxCpuTemp - 7);
  if (c.cpuPool.pinCcd === false) delete c.cpuPool.pinCcd;
  return true;
}

/**
 * Whether the CPU models are pinned to the second CCD: the setting when it was chosen, else on (automatic). The range
 * itself exists only on a two-CCD X3D chip (`plainCcdRange`), so elsewhere nothing is pinned either way.
 *
 * @param setting - `cpuPool.pinCcd` (undefined = automatic).
 * @param plain - The plain CCD's logical CPUs, when this chip has one.
 * @returns The range to pin to, or undefined.
 */
export function pinRange(setting: boolean | undefined, plain: string | undefined): string | undefined {
  return (setting ?? true) ? plain : undefined;
}
