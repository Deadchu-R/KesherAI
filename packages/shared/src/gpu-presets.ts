import type { ModelLoadSettings } from "./model-args.js";

/**
 * A ready-made set of llama.cpp load settings for one GPU class, offered in a model's ⚙ settings (never forced).
 * The values come from the RTX 3090 speed research (RESEARCH_LOG r-20261126-02 / r-20261129-38 / r-20261130-01).
 */
export interface GpuPreset {
  /** Stable id. */
  id: string;
  /** Name in Hebrew and English. */
  title: { he: string; en: string };
  /** The settings, to merge over the model's own. */
  settings: ModelLoadSettings;
}

/**
 * The "RTX 3090" preset: flash attention on, 8-bit context memory, batch 2048 / micro-batch 512 and, when the number of
 * physical cores is known, that many minus two threads (two stay free for the app and the system).
 *
 * @param physicalCores - The computer's physical cores, when known (the page of a phone over remote does not know the
 *   computer's, so it passes nothing and no thread count is set).
 * @returns The preset.
 */
export function rtx3090Preset(physicalCores?: number): GpuPreset {
  const extra = ["-b", "2048", "-ub", "512"];
  if (physicalCores !== undefined && Number.isFinite(physicalCores)) extra.push("-t", String(Math.max(1, Math.floor(physicalCores) - 2)));
  return { id: "rtx3090", title: { he: "RTX 3090 (מהיר)", en: "RTX 3090 (fast)" }, settings: { flash: "on", kv: "q8_0", extra } };
}

/**
 * A model's settings with a preset on top: the preset's flash attention and context memory replace the model's, and its
 * extra arguments replace the same arguments the model already has (under any spelling); the context size, the
 * expert layers and the model's other arguments stay.
 *
 * @param current - The model's settings now.
 * @param preset - The preset to apply.
 * @returns The merged settings (a new object).
 */
export function applyGpuPreset(current: ModelLoadSettings, preset: GpuPreset): ModelLoadSettings {
  const names = (a: string): string[] => FLAG_SPELLINGS.find((g) => g.includes(a)) ?? [a];
  const presetExtra = preset.settings.extra ?? [];
  const drop = new Set<string>();
  for (let i = 0; i < presetExtra.length; i += 2) names(presetExtra[i]!).forEach((n) => drop.add(n));
  const kept: string[] = [];
  const own = current.extra ?? [];
  for (let i = 0; i < own.length; i++) {
    const a = own[i]!;
    const takesValue = i + 1 < own.length && !(own[i + 1]!.startsWith("-") && !/^-\d/.test(own[i + 1]!));
    if (drop.has(a)) {
      if (takesValue) i++;
      continue;
    }
    kept.push(a);
    if (takesValue) kept.push(own[++i]!);
  }
  const extra = [...kept, ...presetExtra];
  return { ...current, ...(preset.settings.flash ? { flash: preset.settings.flash } : {}), ...(preset.settings.kv ? { kv: preset.settings.kv } : {}), ...(extra.length ? { extra } : {}) };
}

/** The spellings of the arguments a preset sets. */
const FLAG_SPELLINGS = [["-b", "--batch-size"], ["-ub", "--ubatch-size"], ["-t", "--threads"]];
