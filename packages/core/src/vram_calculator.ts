/**
 * Exact VRAM fit for a local model (docs/research/gemini/gemini-2026-12-01-kesherai-models-picking-the-id.md,
 * "Zero-Spillover" fit formula): the GGUF weights on disk plus the context's KV cache at Q8_0
 * (KesherAI's default, `--cache-type-k/v q8_0`) plus the multimodal projector (mmproj) when the
 * model is a vision model, all against the VRAM NVML reports for the card:
 *
 *   total_vram_needed = gguf_size + (context_length * num_layers * hidden_dim * 2 * 8 / 8) + mmproj_size
 *
 * The KV term is `context * layers * hidden * 2 (K and V) * 8 bits / 8 bits-per-byte` = one byte per
 * element per layer per head-dim at Q8_0. Everything is pure arithmetic here; only the GPU scan and
 * the file sizes touch the system, and both fail soft (no NVIDIA card or unreadable file → undefined).
 */

import { stat } from "node:fs/promises";
import { totalmem } from "node:os";
import { readGgufHeader } from "./gguf.js";

/** What the fit calculator needs to know about the machine's graphics cards. */
export interface VramGpu {
  /** Card name as NVML reports it, e.g. "NVIDIA GeForce RTX 3090". */
  name: string;
  /** Total VRAM in bytes. */
  vramTotal: number;
  /** VRAM in use right now in bytes (NVML's memory info), when known. */
  vramUsed?: number;
}

/** One model's inputs to the fit calculation. */
export interface VramModelInput {
  /** The GGUF file's size in bytes (its weights on disk). */
  ggufBytes: number;
  /** Context length to plan for (`-c`), in tokens. */
  contextTokens: number;
  /** Transformer layers (`<arch>.block_count` in the GGUF header). */
  numLayers: number;
  /** Hidden dimension (`<arch>.embedding_length` in the GGUF header). */
  hiddenDim: number;
  /** The mmproj (vision projector) file's size in bytes; 0 for a text-only model. */
  mmprojBytes?: number;
}

/** The fit calculation's answer. */
export interface VramFit {
  /** `gguf_size + (context_length * num_layers * hidden_dim * 2 * 8 / 8) + mmproj_size`, in bytes. */
  totalVramNeeded: number;
  /** The weights alone, in bytes. */
  ggufBytes: number;
  /** The Q8_0 KV cache, in bytes. */
  kvCacheBytes: number;
  /** The mmproj, in bytes. */
  mmprojBytes: number;
  /** The card's total VRAM, in bytes, when a card was found. */
  vramTotal?: number;
  /** Free VRAM (total minus used), in bytes, when the card reports it. */
  vramFree?: number;
  /** Whether the whole model fits in the card's total VRAM. */
  fitsTotal: boolean;
  /** Whether it fits in the VRAM free right now (undefined when NVML reports no usage). */
  fitsFree?: boolean;
}

/**
 * The Q8_0 KV cache for one context, in bytes: `context_length * num_layers * hidden_dim * 2 * 8 / 8` —
 * K and V, one byte per element at 8 bits (Q8_0) per layer.
 *
 * @param contextTokens - Context length in tokens.
 * @param numLayers - Transformer layers.
 * @param hiddenDim - Hidden dimension (embedding length).
 * @returns Bytes.
 */
export function q8KvCacheBytes(contextTokens: number, numLayers: number, hiddenDim: number): number {
  return (contextTokens * numLayers * hiddenDim * 2 * 8) / 8;
}

/**
 * The exact VRAM a model needs: `gguf_size + Q8_0 KV cache + mmproj_size`.
 *
 * @param model - The model's sizes and shape (see {@link VramModelInput}).
 * @param gpu - The card to fit against, when one was found (see {@link VramGpu}).
 * @returns The fit (see {@link VramFit}).
 */
export function vramFit(model: VramModelInput, gpu?: VramGpu): VramFit {
  const kv = q8KvCacheBytes(model.contextTokens, model.numLayers, model.hiddenDim);
  const mmproj = model.mmprojBytes ?? 0;
  const total = model.ggufBytes + kv + mmproj;
  const vramFree = gpu && gpu.vramUsed !== undefined ? Math.max(0, gpu.vramTotal - gpu.vramUsed) : undefined;
  return {
    totalVramNeeded: total,
    ggufBytes: model.ggufBytes,
    kvCacheBytes: kv,
    mmprojBytes: mmproj,
    vramTotal: gpu?.vramTotal,
    vramFree,
    fitsTotal: gpu ? total <= gpu.vramTotal : false,
    fitsFree: vramFree !== undefined ? total <= vramFree : undefined,
  };
}

/**
 * Reads a GGUF file's size, its layer count and hidden dimension from its header
 * (`<arch>.block_count`, `<arch>.embedding_length`), for {@link vramFit}. The mmproj size is the
 * file's own size, passed separately.
 *
 * @param ggufPath - The `.gguf` file.
 * @param contextTokens - Context length to plan for (`-c`).
 * @param mmprojPath - The vision projector file, when the model has one.
 * @param gpu - The card to fit against, when one was found.
 * @returns The fit, or undefined when the file is not a readable GGUF.
 */
export async function vramFitOfFile(ggufPath: string, contextTokens: number, mmprojPath: string | undefined, gpu?: VramGpu): Promise<VramFit | undefined> {
  const [size, header, mmproj] = await Promise.all([
    stat(ggufPath).then((s) => s.size).catch(() => undefined),
    readGgufHeader(ggufPath, 4 * 1024 ** 2, (k) => k.startsWith("tokenizer.")).catch(() => undefined),
    mmprojPath ? stat(mmprojPath).then((s) => s.size).catch(() => 0) : Promise.resolve(0),
  ]);
  if (size === undefined || !header) return undefined;
  let arch = "";
  for (const k of header.keys()) if (k.endsWith(".block_count")) { arch = k.slice(0, -".block_count".length); break; }
  const numLayers = Number(header.get(`${arch}.block_count`)) || 0;
  const hiddenDim = Number(header.get(`${arch}.embedding_length`)) || 0;
  if (!numLayers || !hiddenDim) return undefined;
  return vramFit({ ggufBytes: size, contextTokens, numLayers, hiddenDim, mmprojBytes: mmproj }, gpu);
}

/**
 * Scans the NVIDIA cards through NVML (`node-nvml`) and returns them with their total VRAM and the
 * VRAM in use now. When `node-nvml` is not installed or there is no NVIDIA driver, it falls back to
 * system RAM as the budget (a CPU-only machine fits models in RAM) and returns no cards — it never
 * throws.
 *
 * @returns The cards (possibly empty) and the system RAM in bytes.
 */
export async function detectVramHardware(): Promise<{ gpus: VramGpu[]; ramTotal: number }> {
  const ramTotal = totalmem();
  let nvml: typeof import("node-nvml");
  try {
    nvml = await import("node-nvml");
  } catch {
    return { gpus: [], ramTotal };
  }
  try {
    await nvml.nvmlInit();
    const count = await nvml.nvmlDeviceGetCount();
    const gpus: VramGpu[] = [];
    for (let i = 0; i < count; i++) {
      const handle = await nvml.nvmlDeviceGetHandleByIndex(i);
      const [name, mem] = await Promise.all([nvml.nvmlDeviceGetName(handle), nvml.nvmlDeviceGetMemoryInfo(handle)]);
      gpus.push({ name: String(name), vramTotal: Number(mem.total), vramUsed: Number(mem.used) });
    }
    await nvml.nvmlShutdown().catch(() => undefined);
    return { gpus, ramTotal };
  } catch {
    return { gpus: [], ramTotal };
  }
}
