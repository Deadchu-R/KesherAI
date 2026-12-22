/**
 * WDDM shared-VRAM spillover detection and automatic context/offload clamping.
 *
 * On Windows (WDDM) an NVIDIA driver can silently spill GPU allocations into
 * "shared GPU memory" (system RAM over PCIe) when dedicated VRAM is full. The run does not
 * OOM, but it slows down severely. This module detects that risk from a planned
 * allocation and clamps context length / GPU layers before the run starts.
 */

/** Planned model run, sizes in MiB. */
export interface VramRunPlan {
  /** Weights resident on the GPU at `gpuLayers` = totalLayers. */
  weightsMiB: number;
  /** KV cache size for `ctx` tokens at the current KV precision. */
  kvMiBPerKToken: number;
  /** Compute buffers / CUDA context overhead. */
  overheadMiB: number;
  totalLayers: number;
  gpuLayers: number;
  ctx: number;
}

/** Dedicated VRAM state of the card. */
export interface VramState {
  /** Dedicated VRAM total, MiB (RTX 3090: 24576). */
  totalMiB: number;
  /** Dedicated VRAM free right now, MiB (other apps and the desktop use some). */
  freeMiB: number;
  /** Shared GPU memory in use, MiB, when the driver reports it (WDDM). */
  sharedUsedMiB?: number;
}

/** Outcome of clamping a run plan. */
export interface VramClampResult {
  /** Estimated dedicated VRAM needed by the plan, MiB. */
  neededMiB: number;
  /** The plan would spill into shared memory (or already does). */
  spills: boolean;
  /** Parameters after clamping. */
  ctx: number;
  gpuLayers: number;
  /** Human-readable reasons, one per change. */
  notes: string[];
}

/** Keep this much dedicated VRAM free so the driver never starts spilling. */
const HEADROOM_MIB = 512;
const MIN_CTX = 2048;

/** Dedicated VRAM the plan needs, MiB. */
export function estimateNeededMiB(p: VramRunPlan): number {
  const frac = p.totalLayers > 0 ? Math.min(1, Math.max(0, p.gpuLayers / p.totalLayers)) : 1;
  return Math.ceil(p.weightsMiB * frac + (p.kvMiBPerKToken * p.ctx * frac) / 1024 + p.overheadMiB);
}

/** True when the driver reports shared memory use, or the plan does not fit in free VRAM. */
export function detectSharedSpill(p: VramRunPlan, v: VramState): boolean {
  if ((v.sharedUsedMiB ?? 0) > 0) return true;
  return estimateNeededMiB(p) > v.freeMiB - HEADROOM_MIB;
}

/**
 * Clamp context first (halving down to 2048), then GPU layers, until the plan fits in
 * free dedicated VRAM minus headroom. Never raises a value.
 */
export function clampForWddm(p: VramRunPlan, v: VramState): VramClampResult {
  const budget = v.freeMiB - HEADROOM_MIB;
  const notes: string[] = [];
  const spills = detectSharedSpill(p, v);
  let ctx = p.ctx;
  let layers = p.gpuLayers;
  const need = (): number => estimateNeededMiB({ ...p, ctx, gpuLayers: layers });

  if ((v.sharedUsedMiB ?? 0) > 0) notes.push("Driver already uses shared GPU memory.");
  while (need() > budget && ctx > MIN_CTX) ctx = Math.max(MIN_CTX, Math.floor(ctx / 2));
  if (ctx < p.ctx) notes.push(`Context ${p.ctx} -> ${ctx}.`);
  if (need() > budget && layers > 0) {
    const before = layers;
    while (need() > budget && layers > 0) layers--;
    notes.push(`GPU layers ${before} -> ${layers}.`);
  }
  return { neededMiB: need(), spills, ctx, gpuLayers: layers, notes };
}

/** Replaces the value after the first of `names` in `args`, or appends `name value`. */
function setArg(args: string[], names: string[], name: string, value: string): string[] {
  const out = [...args];
  const i = out.findIndex((a) => names.includes(a));
  if (i >= 0 && i + 1 < out.length) out[i + 1] = value;
  else out.push(name, value);
  return out;
}

/**
 * Applies the clamp to llama-server arguments: lowers `-c` and `-ngl` only when the plan would spill.
 * @returns The new arguments (the same array content when nothing changed) and the clamp result.
 */
export function clampLlamaArgsForWddm(args: string[], p: VramRunPlan, v: VramState): { args: string[]; result: VramClampResult } {
  const result = clampForWddm(p, v);
  let out = args;
  if (result.ctx < p.ctx) out = setArg(out, ["-c", "--ctx-size"], "-c", String(result.ctx));
  if (result.gpuLayers < p.gpuLayers) out = setArg(out, ["-ngl", "--n-gpu-layers", "--gpu-layers"], "-ngl", String(result.gpuLayers));
  return { args: out, result };
}
