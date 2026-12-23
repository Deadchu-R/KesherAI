/**
 * Opt-in math/reasoning presets: small math-strong local models, and a KV-cache warning for 8-24 GB GPUs.
 * Long reasoning chains grow the KV cache; a model that fits the card by weights alone can still spill into RAM.
 */

/** One preset in the selector. */
export interface ReasoningPreset {
  id: string;
  label: string;
  /** Parameters in billions. */
  paramsB: number;
  /** Weights size at Q4 in GB (approximate). */
  weightsGb: number;
}

/** Math-strong small reasoning models (opt-in; nothing is downloaded by choosing one). */
export const REASONING_PRESETS: readonly ReasoningPreset[] = [
  { id: "reason-4b", label: "Qwen3 4B thinking", paramsB: 4, weightsGb: 2.6 },
  { id: "reason-8b", label: "Qwen3 8B thinking", paramsB: 8, weightsGb: 5.2 },
  { id: "reason-14b", label: "DeepSeek-R1-Distill 14B", paramsB: 14, weightsGb: 9.5 },
  { id: "reason-24b", label: "Magistral Small 24B", paramsB: 24, weightsGb: 14.5 },
];

/** Rough KV-cache size in GB for a reasoning run (long chains, ~16k tokens, fp16). */
export function reasoningKvGb(paramsB: number): number {
  return Math.round(paramsB * 0.1 * 10) / 10 + 0.5;
}

/** A warning when weights + KV cache (+ 1 GB overhead) do not fit in the card; null when it fits or there is no GPU. */
export function kvSpilloverWarning(p: ReasoningPreset, vramGb: number): { needGb: number; vramGb: number; kvGb: number } | null {
  if (vramGb <= 0 || vramGb > 24.5) return null;
  const kvGb = reasoningKvGb(p.paramsB);
  const needGb = Math.round((p.weightsGb + kvGb + 1) * 10) / 10;
  return needGb > vramGb ? { needGb, vramGb, kvGb } : null;
}
