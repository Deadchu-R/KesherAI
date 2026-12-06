/**
 * Curated model presets for 24 GB VRAM GPUs (RTX 3090 / 4090). Each entry pairs a recommended GGUF quantisation with
 * the llama-server flags that keep the model fully in VRAM at its target context, with flash attention on and a Q8_0
 * KV cache. Built from the research in docs/research/gemini/gemini-2026-12-01-kesherai-models-picking-the-id.md
 * ("Build curated 24GB hardware model preset registry").
 *
 * The registry is read-only: the UI offers these as one-click starting points, and the user's own per-model settings
 * still win when set. Nothing here names a file, port or key — only load-time and sampling flags from model-args.ts.
 */
import type { ModelLoadSettings } from "./model-args.js";
import type { SamplingValues } from "./sampling-presets.js";

/** What kind of work a preset is tuned for. */
export type HardwarePresetRole = "coding" | "hebrew" | "vision" | "general";

/** One curated preset for a 24 GB GPU. */
export interface HardwarePreset {
  /** Short id for storage and lookup. */
  id: string;
  /** Display name shown in the UI. */
  name: string;
  /** The role this preset is best for. */
  role: HardwarePresetRole;
  /** A one-line description of what it fits and why. */
  description: string;
  /** The GGUF file name pattern this preset targets (no path, no URL). */
  ggufPattern: string;
  /** Load settings passed to llama-server when this preset is chosen. */
  load: ModelLoadSettings;
  /** Sampling values applied unless the user overrides them. */
  sampling: SamplingValues;
}

/**
 * The curated 24 GB presets. Each keeps weights + KV cache + multimodal projector under ~22 GB usable VRAM (the rest
 * reserved for the desktop compositor and browser), with flash attention on and Q8_0 KV for the full context window.
 *
 * Sources per model (see the research doc):
 * - Qwen3.8-27B Q4_K_M: coding/general, 64K ctx, vendor temp 0.6 agent / 0.7 chat.
 * - Qwen3-Coder-30B-A3B IQ4_XS: MoE coding specialist, 64K ctx, active experts fit in 24 GB.
 * - Gemma 4 31B-it Q4_K_M: vision/browser, strict JSON/tool adherence, vendor temp 1.0.
 * - Dicta-LM 3.0 24B Q4_K_M: Hebrew sovereign model, 32K ctx.
 * - HEBATRON-30B-A3B Q4_K_M: Hebrew MoE, 32K ctx, active experts fit in 24 GB.
 */
export const HARDWARE_PRESETS_24GB: readonly HardwarePreset[] = [
  {
    id: "qwen3.8-27b-q4km",
    name: "Qwen3.8 27B Q4_K_M",
    role: "coding",
    description: "Default coding and general chat. Fits 64K context fully in 24 GB with Q8_0 KV.",
    ggufPattern: "Qwen3.8-27B-Q4_K_M.gguf",
    load: { ctx: 65536, kv: "q8_0", flash: "on" },
    sampling: { temperature: 0.6, topP: 0.95, topK: 20, minP: 0, presencePenalty: 0 },
  },
  {
    id: "qwen3-coder-30b-a3b-iq4xs",
    name: "Qwen3 Coder 30B A3B IQ4_XS",
    role: "coding",
    description: "MoE coding specialist. Only active experts load; fits 64K in 24 GB.",
    ggufPattern: "Qwen3-Coder-30B-A3B-IQ4_XS.gguf",
    load: { ctx: 65536, kv: "q8_0", flash: "on", cpuMoe: 0 },
    sampling: { temperature: 0.6, topP: 0.95, topK: 20, minP: 0, presencePenalty: 0 },
  },
  {
    id: "gemma4-31b-it-q4km",
    name: "Gemma 4 31B-it Q4_K_M",
    role: "vision",
    description: "Vision and browser tasks. Strict tool/JSON adherence, 32K context in 24 GB.",
    ggufPattern: "gemma-4-31b-it-Q4_K_M.gguf",
    load: { ctx: 32768, kv: "q8_0", flash: "on" },
    sampling: { temperature: 1.0, topP: 0.95, topK: 64 },
  },
  {
    id: "dictalm3-24b-q4km",
    name: "Dicta-LM 3.0 24B Q4_K_M",
    role: "hebrew",
    description: "Hebrew sovereign dense model. Best Hebrew prose and reasoning at 32K context.",
    ggufPattern: "Dicta-LM-3.0-24B-Q4_K_M.gguf",
    load: { ctx: 32768, kv: "q8_0", flash: "on" },
    sampling: { temperature: 0.7, topP: 0.9, topK: 40, minP: 0.05 },
  },
  {
    id: "hebatron-30b-a3b-q4km",
    name: "HEBATRON 30B A3B Q4_K_M",
    role: "hebrew",
    description: "Hebrew MoE specialist. Active experts fit 32K context in 24 GB.",
    ggufPattern: "HEBATRON-30B-A3B-Q4_K_M.gguf",
    load: { ctx: 32768, kv: "q8_0", flash: "on", cpuMoe: 0 },
    sampling: { temperature: 0.7, topP: 0.9, topK: 40, minP: 0.05 },
  },
] as const;

/**
 * Finds a curated preset by its id.
 *
 * @param id - One of the ids in {@link HARDWARE_PRESETS_24GB}.
 * @returns The preset, or `undefined` when not found.
 */
export function findHardwarePreset(id: string): HardwarePreset | undefined {
  return HARDWARE_PRESETS_24GB.find((p) => p.id === id);
}

/**
 * Picks the best curated preset for a role. Returns the first match in registry order.
 *
 * @param role - The kind of work.
 * @returns The preset, or `undefined` when the role has none.
 */
export function hardwarePresetForRole(role: HardwarePresetRole): HardwarePreset | undefined {
  return HARDWARE_PRESETS_24GB.find((p) => p.role === role);
}

/**
 * Whether a GGUF file name matches a curated preset's pattern (case-insensitive substring).
 *
 * @param fileName - The GGUF file name (no path).
 * @returns The matching preset, or `undefined`.
 */
export function matchHardwarePreset(fileName: string): HardwarePreset | undefined {
  const n = fileName.toLowerCase();
  return HARDWARE_PRESETS_24GB.find((p) => n.includes(p.ggufPattern.toLowerCase().replace(/\.gguf$/i, "")));
}