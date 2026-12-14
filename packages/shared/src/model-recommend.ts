/**
 * "Best model per task for this computer": a pure ranking over a small curated list (research 1.12, "KesherAI models:
 * picking the ideal local model per task on an RTX 3090 + 94 GB RAM"). No downloads and no engine calls: it takes the
 * graphics card's memory and the RAM and answers, per task, which model fits entirely in video memory (the
 * "zero-spillover" rule: weights + vision projector + KV cache at the chosen context + headroom must fit), and in which
 * order. A model that would spill into RAM is listed last and flagged, never silently recommended.
 *
 * The qualities are rough 0–100 ratings taken from the report's per-task order (not benchmarks); the speeds are the
 * report's reference speeds for a card with about 936 GB/s of memory bandwidth (RTX 3090) and are only a ranking aid.
 */
import { isRepoId } from "./pick-source.js";

/** The tasks a pick is made for. */
export type PickTask = "chat" | "code" | "vision" | "hebrew" | "router";

/** Every task, in the order the card shows them. */
export const PICK_TASKS: readonly PickTask[] = ["chat", "code", "vision", "hebrew", "router"];

/** One curated model at one quantisation. */
export interface PickModel {
  /** Short stable id. */
  id: string;
  /** The name shown. */
  name: string;
  /** The quantisation the numbers are for. */
  quant: string;
  /** Size of the weights on disk / in memory, GB. */
  weightsGb: number;
  /** Vision projector (mmproj), GB; 0 when the model is text only. */
  mmprojGb: number;
  /** KV cache with Flash Attention and q8_0 KV, GB for 32K tokens of context. */
  kvGbPer32k: number;
  /** Reference decode speed when fully in video memory (tokens/s on an RTX 3090). */
  refTps: number;
  /** Quality per task, 0–100; a task missing here means the model is not for it (e.g. no vision). */
  quality: Partial<Record<PickTask, number>>;
  /** Hugging Face repo of the GGUF files (`owner/name`), when a newer curated list names it; see pick-source.ts. */
  repo?: string;
}

/** The curated list (research 1.12). Update it with the research, not with the code around it. */
export const PICK_MODELS: readonly PickModel[] = [
  { id: "qwen38-27b", name: "Qwen3.8 27B", quant: "Q4_K_M", weightsGb: 17.1, mmprojGb: 0.86, kvGbPer32k: 1.05, refTps: 48, quality: { chat: 90, code: 90, vision: 80, hebrew: 70 } },
  { id: "qwen36-27b", name: "Qwen3.6 27B", quant: "Q4_K_M", weightsGb: 16.5, mmprojGb: 1.0, kvGbPer32k: 1.05, refTps: 50, quality: { chat: 86, code: 86, vision: 78, hebrew: 68 } },
  { id: "gemma4-31b", name: "Gemma 4 31B", quant: "Q4_K_M", weightsGb: 18.4, mmprojGb: 1.12, kvGbPer32k: 1.75, refTps: 42, quality: { chat: 88, code: 78, vision: 92, hebrew: 72 } },
  { id: "qwen3-coder-30b-a3b", name: "Qwen3 Coder 30B-A3B", quant: "IQ4_XS", weightsGb: 16.5, mmprojGb: 0, kvGbPer32k: 0.8, refTps: 115, quality: { chat: 70, code: 88, hebrew: 55 } },
  { id: "dicta-lm3-24b", name: "Dicta-LM 3.0 24B", quant: "Q4_K_M", weightsGb: 14.5, mmprojGb: 0, kvGbPer32k: 1.2, refTps: 52, quality: { chat: 75, code: 40, hebrew: 95 } },
  { id: "hebatron-30b-a3b", name: "HEBATRON 30B-A3B", quant: "Q4_K_M", weightsGb: 17.5, mmprojGb: 0, kvGbPer32k: 0.8, refTps: 110, quality: { chat: 72, code: 45, hebrew: 90 } },
  { id: "ministral3-14b", name: "Ministral 3 14B", quant: "Q6_K", weightsGb: 12, mmprojGb: 0.7, kvGbPer32k: 0.9, refTps: 65, quality: { chat: 76, code: 65, vision: 78, hebrew: 60 } },
  { id: "qwen35-9b", name: "Qwen3.5 9B", quant: "Q5_K_M", weightsGb: 6.5, mmprojGb: 0, kvGbPer32k: 0.6, refTps: 105, quality: { chat: 70, code: 65, hebrew: 55, router: 85 } },
  { id: "gemma4-e4b", name: "Gemma 4 E4B", quant: "Q8_0", weightsGb: 9.5, mmprojGb: 0.6, kvGbPer32k: 0.4, refTps: 95, quality: { chat: 60, code: 50, vision: 60, hebrew: 50, router: 80 } },
];

/** The computer's memory, as the pick needs it. */
export interface PickHardware {
  /** The biggest graphics card's memory, GB (0 when there is none). */
  vramGb: number;
  /** System RAM, GB. */
  ramGb: number;
}

/** Context sizes tried, largest first (tokens). */
export const PICK_CONTEXTS: readonly number[] = [65_536, 32_768, 16_384, 8_192];
/** Video memory kept free for the desktop and the browser, GB (the report: 1.5–2.0). */
export const VRAM_HEADROOM_GB = 1.5;
/** A model that spills into RAM runs about this many times slower (the report: 5–20x). */
export const SPILL_SLOWDOWN = 8;

/** One model's place in a task's ranking. */
export interface PickRow {
  model: PickModel;
  /** Rank score, higher is better. */
  score: number;
  /** True when everything fits in video memory at `contextTokens`. */
  fitsVram: boolean;
  /** The context it was sized for (tokens); the largest of PICK_CONTEXTS that fits, or the smallest when none does. */
  contextTokens: number;
  /** Total memory needed at that context, GB. */
  needGb: number;
  /** Estimated decode speed here, tokens/s. */
  tokensPerSecond: number;
  /** False when even RAM plus video memory cannot hold it. */
  possible: boolean;
}

/**
 * Memory one model needs at a context: weights + projector + KV cache (grows linearly with the context) + headroom.
 *
 * @param m - The model.
 * @param contextTokens - The context size in tokens.
 * @returns GB.
 */
export function needGb(m: PickModel, contextTokens: number): number {
  return Math.round((m.weightsGb + m.mmprojGb + (m.kvGbPer32k * contextTokens) / 32_768 + VRAM_HEADROOM_GB) * 100) / 100;
}

/**
 * Exact VRAM fit check for a GGUF model with Q8_0 KV cache and an optional mmproj projector.
 *
 * The calculation matches llama.cpp's runtime layout: weights (the GGUF file size scaled by the quantisation factor),
 * the vision projector when present, the KV cache at Q8_0 (one byte per element × layers × heads × head_dim × 2 for
 * K+V × context), and a fixed runtime overhead for compute buffers and the desktop. No spillover: everything must fit
 * in video memory, or the model is rejected. System RAM is only a fallback budget for CPU offload, which this checker
 * does not consider — it answers "will it run fully on the GPU".
 *
 * @param opts.weightsBytes - Size of the GGUF weights file, bytes.
 * @param opts.quantFactor - Multiplier for the weights once loaded (dequantisation buffers); 1.05 for Q4_K_M, 1.03 for Q8_0/F16.
 * @param opts.mmprojBytes - Size of the vision projector file, bytes; 0 when text-only.
 * @param opts.kvQ80BytesPerToken - Bytes of Q8_0 KV cache per token (layers × heads × head_dim × 2). Measured per model.
 * @param opts.contextTokens - Context length the model is loaded with.
 * @param opts.vramBytes - Free video memory available for the model, bytes.
 * @param opts.runtimeOverheadBytes - Fixed overhead for the runtime and the desktop, bytes (default 512 MB).
 * @returns Whether the model fits entirely in video memory, and the breakdown in bytes.
 */
export function exactVramFit(opts: {
  weightsBytes: number;
  quantFactor: number;
  mmprojBytes: number;
  kvQ80BytesPerToken: number;
  contextTokens: number;
  vramBytes: number;
  runtimeOverheadBytes?: number;
}): { fits: boolean; weightsLoaded: number; mmproj: number; kvCache: number; overhead: number; total: number; freeAfter: number } {
  const weightsLoaded = Math.round(opts.weightsBytes * opts.quantFactor);
  const mmproj = opts.mmprojBytes;
  const kvCache = Math.max(0, opts.kvQ80BytesPerToken) * Math.max(0, opts.contextTokens);
  const overhead = opts.runtimeOverheadBytes ?? 512 * 1024 ** 2;
  const total = weightsLoaded + mmproj + kvCache + overhead;
  const freeAfter = opts.vramBytes - total;
  return { fits: freeAfter >= 0, weightsLoaded, mmproj, kvCache, overhead, total, freeAfter };
}

/** How much a task weighs speed against quality (the router lives on speed). */
const SPEED_WEIGHT: Record<PickTask, number> = { chat: 0.25, code: 0.25, vision: 0.2, hebrew: 0.15, router: 0.5 };

/**
 * Ranks the curated models for one task on one computer. Models that fit in video memory come first (best score
 * first), then the ones that would spill into RAM (flagged), and models that cannot run at all are left out.
 *
 * @param task - The task.
 * @param hw - The computer's video memory and RAM.
 * @param models - The list to rank (default: the curated one).
 * @returns Rows, best first.
 */
export function rankForTask(task: PickTask, hw: PickHardware, models: readonly PickModel[] = PICK_MODELS): PickRow[] {
  const rows: PickRow[] = [];
  for (const model of models) {
    const q = model.quality[task];
    if (q === undefined) continue;
    const fitting = PICK_CONTEXTS.find((c) => needGb(model, c) <= hw.vramGb);
    const fitsVram = fitting !== undefined;
    const contextTokens = fitting ?? PICK_CONTEXTS[PICK_CONTEXTS.length - 1]!;
    const need = needGb(model, contextTokens);
    // Spilling is possible only when the rest fits in RAM, keeping 30% of it for the system.
    const possible = fitsVram || need - hw.vramGb <= hw.ramGb * 0.7;
    if (!possible) continue;
    const tokensPerSecond = Math.round(fitsVram ? model.refTps : model.refTps / SPILL_SLOWDOWN);
    const w = SPEED_WEIGHT[task];
    const score = Math.round((q * (1 - w) + Math.min(100, (tokensPerSecond / 60) * 100) * w) * 10) / 10;
    rows.push({ model, score, fitsVram, contextTokens, needGb: need, tokensPerSecond, possible });
  }
  return rows.sort((a, b) => Number(b.fitsVram) - Number(a.fitsVram) || b.score - a.score);
}

/**
 * The best pick for every task on this computer.
 *
 * @param hw - The computer's video memory and RAM.
 * @param top - How many rows to keep per task (default 3).
 * @returns Each task with its ranked rows (empty when nothing can run for it).
 */
export function recommendPerTask(hw: PickHardware, top = 3, models: readonly PickModel[] = PICK_MODELS): Array<{ task: PickTask; rows: PickRow[] }> {
  return PICK_TASKS.map((task) => ({ task, rows: rankForTask(task, hw, models).slice(0, top) }));
}

/**
 * Reads a newer curated list (the JSON a research report was turned into: an array of models, or `{ models: [...] }`).
 * Entries that are malformed (a missing id/name/quant, a size that is not a positive number, no valid quality) are
 * dropped one by one, so one bad row never costs the rest. Quality values are clamped to 0-100.
 *
 * @param raw - The parsed JSON.
 * @returns The valid models (possibly none).
 */
export function parseCuratedUpdate(raw: unknown): PickModel[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { models?: unknown }).models) ? (raw as { models: unknown[] }).models : [];
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const out: PickModel[] = [];
  for (const item of list.slice(0, 100)) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const weightsGb = num(m.weightsGb);
    const kvGbPer32k = num(m.kvGbPer32k);
    const refTps = num(m.refTps);
    if (typeof m.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(m.id) || typeof m.name !== "string" || !m.name.trim() || typeof m.quant !== "string" || !m.quant.trim()) continue;
    if (!weightsGb || weightsGb <= 0 || kvGbPer32k === undefined || !refTps || refTps <= 0) continue;
    const quality: Partial<Record<PickTask, number>> = {};
    const q = m.quality && typeof m.quality === "object" ? (m.quality as Record<string, unknown>) : {};
    for (const task of PICK_TASKS) {
      const v = num(q[task]);
      if (v !== undefined) quality[task] = Math.min(100, v);
    }
    if (!Object.keys(quality).length) continue;
    out.push({ id: m.id, name: m.name.trim().slice(0, 60), quant: m.quant.trim().slice(0, 20), weightsGb, mmprojGb: num(m.mmprojGb) ?? 0, kvGbPer32k, refTps, quality, ...(isRepoId(m.repo) ? { repo: m.repo } : {}) });
  }
  return out;
}

/**
 * The curated list with a newer one laid over it: a model with the same id is replaced, a new id is added.
 *
 * @param base - The built-in list.
 * @param update - Models from {@link parseCuratedUpdate}.
 * @returns The merged list (the base order first, new models after).
 */
export function mergePickModels(base: readonly PickModel[], update: readonly PickModel[]): PickModel[] {
  const byId = new Map(update.map((m) => [m.id, m] as const));
  const merged = base.map((m) => byId.get(m.id) ?? m);
  for (const m of update) if (!base.some((b) => b.id === m.id)) merged.push(m);
  return merged;
}
