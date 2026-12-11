/**
 * Works out how much memory a GGUF model needs and flags a configuration that would sit above 95% of the
 * physical graphics card. It only does arithmetic on the header (`gguf-moe.ts`), so nothing is loaded and no
 * model runs: the caller reads the first megabytes of the file, and passes the card's and the system's memory.
 * Weights split between the GPU and system memory the way `moe-offload.ts` plans it — a dense model by its
 * GPU layers, a MoE model by the expert layers left on the processor — and the vision projector (`mmproj`)
 * counts on the GPU only when the model actually sees pictures.
 */
import { isMoeHeader, type GgufMoeHeader } from "./gguf-moe.js";

const GIB = 1024 ** 3;

/** Bytes per context-memory value: f16 is 2; q8_0 is a 32-value block of 34 bytes (32 int8 plus an f16 scale). */
const KV_BYTES: Record<"f16" | "q8_0", number> = { f16: 2, q8_0: 34 / 32 };

/** The share of the physical card a configuration may use: KesherAI flags anything above this. */
export const VRAM_LIMIT = 0.95;

/** One configuration to measure. */
export interface ModelFitOptions {
  /** The card's physical memory in bytes (all cards together). */
  vramBytes: number;
  /** The system's physical memory in bytes. */
  ramBytes: number;
  /** Context tokens this configuration runs with. */
  ctx: number;
  /** The context memory's type (default `q8_0`, what KesherAI launches with). */
  kv?: "f16" | "q8_0";
  /** Load the `mmproj` projector beside the model (default: true when the model has one). */
  vision?: boolean;
  /** Expert layers kept on the processor (MoE only; default 0 = every expert on the GPU). */
  cpuMoeLayers?: number;
  /** Layers kept on the GPU of a dense model (default: all of them). */
  gpuLayers?: number;
}

/** What one configuration needs. */
export interface ModelFit {
  /** The context tokens measured. */
  ctx: number;
  /** The context memory's type used. */
  kv: "f16" | "q8_0";
  /** Context memory for `ctx` tokens, in bytes. */
  kvBytes: number;
  /** Model weights that sit on the GPU, in bytes. */
  gpuWeightsBytes: number;
  /** Model weights that sit in system memory, in bytes. */
  ramWeightsBytes: number;
  /** The vision projector on the GPU (0 without vision), in bytes. */
  visionBytes: number;
  /** Memory the configuration needs on the card: GPU weights + context memory + projector, in bytes. */
  vramBytes: number;
  /** Memory it needs in the system: the weights kept in RAM, in bytes. */
  ramBytes: number;
  /** `vramBytes` as a share of the card's physical memory (0 with no card, which uses none). */
  vramUse: number;
  /** True when the configuration would go above 95% of the physical VRAM — the flag to obey. */
  over95Vram: boolean;
  /** True when it fits: not above 95% of the card, and the offloaded weights fit in system memory. */
  fits: boolean;
}

/** How a calculator was made: the model's projector file, in bytes. */
export interface ModelFitCalculatorOptions {
  /** The `mmproj` file beside the model, in bytes; 0 for a text-only model. */
  mmprojBytes?: number;
}

/**
 * Measures GGUF models from their headers: VRAM, RAM and context memory per configuration, with the
 * 95%-of-the-card flag.
 */
export class ModelFitCalculator {
  /** The projector's size in bytes (0 for a text-only model). */
  private readonly mmprojBytes: number;

  /**
   * @param h - The model's header (from `readGgufMoeHeader`, with the file size so its tensor sizes are exact).
   * @param opts - The projector file beside the model, when the model sees pictures.
   */
  constructor(private readonly h: GgufMoeHeader, opts: ModelFitCalculatorOptions = {}) {
    this.mmprojBytes = Math.max(0, opts.mmprojBytes ?? 0);
  }

  /**
   * The context memory's size for `ctx` tokens.
   *
   * @param ctx - Context tokens.
   * @param type - `f16` or `q8_0`.
   * @returns Bytes; 0 when the header has no attention sizes or no context.
   */
  private kvBytesFor(ctx: number, type: "f16" | "q8_0"): number {
    const h = this.h;
    if (ctx <= 0 || !h.headCount || !h.embeddingLength || !h.blockCount) return 0;
    const headDim = h.embeddingLength / h.headCount;
    // K and V for every layer: 2 * layers * kv-heads * head-dim * tokens, at the type's bytes per value.
    return 2 * h.blockCount * h.headCountKv * headDim * ctx * KV_BYTES[type];
  }

  /**
   * One configuration of this model: how much of the card and of the system memory it needs, and whether
   * that passes the 95%-of-the-card rule.
   *
   * @param opts - The machine's physical memory, the context, and how the weights are split.
   * @returns The measured configuration.
   */
  fit(opts: ModelFitOptions): ModelFit {
    const h = this.h;
    const type = opts.kv ?? "q8_0";
    const kvBytes = this.kvBytesFor(opts.ctx, type);
    const moe = isMoeHeader(h);

    let gpuWeightsBytes: number;
    let ramWeightsBytes: number;
    if (moe) {
      // Attention, embeddings and shared experts stay on the GPU; whole expert layers move to the processor.
      const perLayer = h.blockCount > 0 ? h.expertBytes / h.blockCount : 0;
      const cpuLayers = Math.max(0, Math.min(h.blockCount, Math.floor(opts.cpuMoeLayers ?? 0)));
      ramWeightsBytes = cpuLayers * perLayer;
      gpuWeightsBytes = h.nonExpertBytes + (h.blockCount - cpuLayers) * perLayer;
    } else {
      // Dense: the weights are spread over the layers, so a layer count is a share of them.
      const layers = h.blockCount;
      const onGpu = layers > 0 ? Math.max(0, Math.min(layers, Math.floor(opts.gpuLayers ?? layers))) : layers;
      const share = layers > 0 ? onGpu / layers : 1;
      gpuWeightsBytes = h.totalBytes * share;
      ramWeightsBytes = h.totalBytes - gpuWeightsBytes;
    }

    const vision = opts.vision ?? this.mmprojBytes > 0;
    const projector = vision ? this.mmprojBytes : 0;
    // With no card at all llama.cpp runs every layer and the projector in system memory (`-ngl 0`).
    const noCard = opts.vramBytes <= 0;
    if (noCard) {
      ramWeightsBytes += gpuWeightsBytes;
      gpuWeightsBytes = 0;
    }
    const visionBytes = noCard ? 0 : projector;
    const kvOnGpu = !noCard;
    const vramBytes = gpuWeightsBytes + (kvOnGpu ? kvBytes : 0) + visionBytes;
    const ramBytes = ramWeightsBytes + (kvOnGpu ? 0 : kvBytes) + (noCard ? projector : 0);
    const vramUse = opts.vramBytes > 0 ? vramBytes / opts.vramBytes : 0;
    const over95Vram = vramBytes > VRAM_LIMIT * opts.vramBytes;
    return {
      ctx: opts.ctx,
      kv: type,
      kvBytes,
      gpuWeightsBytes,
      ramWeightsBytes,
      visionBytes,
      vramBytes,
      ramBytes,
      vramUse,
      over95Vram,
      fits: !over95Vram && ramBytes <= opts.ramBytes,
    };
  }

  /**
   * The same model at several contexts (8K, 32K, 128K and so on), so every configuration is flagged.
   *
   * @param ctxs - Context lengths to measure.
   * @param opts - Everything except the context (it is taken from `ctxs`).
   * @returns One measurement per context, in the order given.
   */
  fitsAt(ctxs: readonly number[], opts: Omit<ModelFitOptions, "ctx">): ModelFit[] {
    return ctxs.map((ctx) => this.fit({ ...opts, ctx }));
  }
}
