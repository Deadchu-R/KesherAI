/**
 * The VRAM check of a GGUF model before it is downloaded, from the file's own header. The header sits at the start of
 * the file, so a few megabytes fetched with a range request tell the layers, the key/value heads and their widths:
 * the KV cache is then computed exactly (layers × context × KV heads × (key + value width) × bytes per element)
 * instead of guessed from the file size, and the largest context that still fits on the graphics card is known.
 * Nothing of the weights is read and nothing is written to the disk.
 */
import { readGgufMoeHeader, type GgufMoeHeader, type GgufMoeResult } from "@kesher/shared";
import { fitOfNeed, type MemoryBudget, type RunFitEstimate } from "./fit.js";

const GB = 1024 ** 3;

/** The memory a GGUF chat model needs, from its header. */
export interface GgufFit extends RunFitEstimate {
  /** The weights (the file's size). */
  weightsBytes: number;
  /** The KV cache at `contextTokens`. */
  kvBytes: number;
  /** llama.cpp's compute buffer and the rest (a fixed allowance). */
  overheadBytes: number;
  /** The context the estimate used (tokens). */
  contextTokens: number;
  /** The model's trained context (tokens), 0 when the header does not say. */
  trainedContext: number;
  /** The largest context (tokens, a multiple of 1024) that keeps the whole model on the graphics card; 0 when even the weights do not fit. */
  maxGpuContext: number;
  /** Layers, from the header. */
  layers: number;
  /** A mixture-of-experts model (its experts can wait in system memory). */
  moe: boolean;
}

/** Options for {@link ggufFit}. */
export interface GgufFitOptions {
  /** Context length in tokens (default 8192, what KesherAI starts a model with). */
  contextTokens?: number;
  /** Bytes per KV element: 2 for f16 (default), 1 for q8_0. */
  kvElementBytes?: number;
}

/** Compute buffer and driver allowance besides weights and KV cache (llama.cpp's own is 0.3–0.8 GB for chat models). */
const OVERHEAD = 0.5 * GB;

/**
 * KV cache bytes per token of context, from the header: every layer keeps a key and a value per KV head.
 *
 * @param h - The header ({@link readGgufMoeHeader}).
 * @param kvElementBytes - Bytes per element (2 for f16, 1 for q8_0).
 * @returns Bytes per token, or 0 when the header lacks the layer or head counts.
 */
export function kvBytesPerToken(h: Pick<GgufMoeHeader, "blockCount" | "headCount" | "headCountKv" | "embeddingLength" | "keyLength" | "valueLength">, kvElementBytes = 2): number {
  if (!(h.blockCount > 0) || !(h.headCountKv > 0)) return 0;
  const headDim = h.headCount > 0 && h.embeddingLength > 0 ? h.embeddingLength / h.headCount : 0;
  const k = h.keyLength || headDim;
  const v = h.valueLength || k;
  if (!(k > 0)) return 0;
  return h.blockCount * h.headCountKv * (k + v) * kvElementBytes;
}

/**
 * Whether a GGUF chat model runs on this computer, with the exact KV cache from its header.
 *
 * @param h - The header ({@link readGgufMoeHeader}).
 * @param fileBytes - The file's size (all parts of a split file together).
 * @param budget - From {@link budgetOf}.
 * @param opts - Context and KV element size.
 * @returns The fit and its parts, or undefined when the header lacks what the KV cache needs.
 */
export function ggufFit(h: GgufMoeHeader, fileBytes: number, budget: MemoryBudget, opts: GgufFitOptions = {}): GgufFit | undefined {
  const perToken = kvBytesPerToken(h, opts.kvElementBytes ?? 2);
  if (!perToken || !(fileBytes > 0)) return undefined;
  const trained = h.contextLength > 0 ? h.contextLength : 0;
  // Never more than the model was trained for: llama.cpp clamps it too.
  const ctx = Math.max(512, Math.min(opts.contextTokens ?? 8192, trained || Number.MAX_SAFE_INTEGER));
  const kv = perToken * ctx;
  const r = fitOfNeed(fileBytes + kv + OVERHEAD, budget);
  const usable = budget.unified ? budget.vram : Math.max(0, budget.vram - Math.max(0.5 * GB, budget.vram * 0.06));
  const room = usable - fileBytes - OVERHEAD;
  let maxGpuContext = room > 0 ? Math.floor(room / perToken / 1024) * 1024 : 0;
  if (trained) maxGpuContext = Math.min(maxGpuContext, trained);
  return {
    ...r,
    weightsBytes: fileBytes,
    kvBytes: kv,
    overheadBytes: OVERHEAD,
    contextTokens: ctx,
    trainedContext: trained,
    maxGpuContext,
    layers: h.blockCount,
    moe: h.expertCount > 1,
  };
}

/** The context memory types llama.cpp takes (`--cache-type-k/v`), with their bytes per element (q8_0 and q4_0 carry a scale per 32 values). */
export const KV_TYPES = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 } as const;

/** One of {@link KV_TYPES}. */
export type KvType = keyof typeof KV_TYPES;

/** One row of {@link kvProfile}: one context size. */
export interface KvProfileRow {
  /** Tokens. */
  context: number;
  /** KV cache bytes per type. */
  kv: Record<KvType, number>;
  /** Whether weights + KV + overhead fit on the graphics card, per type. */
  fitsGpu: Record<KvType, boolean>;
}

/** The KV cache of one model at each context size ({@link kvProfile}). */
export interface KvProfile {
  /** Bytes per token at f16. */
  perTokenF16: number;
  trainedContext: number;
  weightsBytes: number;
  overheadBytes: number;
  /** The memory the card offers (after the driver's share). */
  gpuBytes: number;
  rows: KvProfileRow[];
  /** The largest context (a multiple of 1024, up to the trained one) that stays on the card, per type; 0 when even the weights do not fit. */
  maxGpuContext: Record<KvType, number>;
  /** The suggestion: the smallest cache type that reaches `want` tokens on the card, else the one that reaches the most. */
  suggest: { type: KvType; context: number };
}

/** The context sizes a profile lists (then cut at the trained context). */
export const PROFILE_CONTEXTS = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];

/**
 * The KV cache profile of one model per context size: how much memory the context takes at f16, q8_0 and q4_0, and
 * the largest context each keeps on the graphics card. From the GGUF header only; nothing loads.
 *
 * @param h - The header ({@link readGgufMoeHeader}).
 * @param fileBytes - The model file's size (all parts).
 * @param budget - From {@link budgetOf}.
 * @param want - The context the user would like (default 32768): the suggestion prefers f16, then q8_0, then q4_0 at it.
 * @returns The profile, or undefined when the header lacks the KV sizes.
 */
export function kvProfile(h: GgufMoeHeader, fileBytes: number, budget: MemoryBudget, want = 32768): KvProfile | undefined {
  const perTokenF16 = kvBytesPerToken(h, 2);
  if (!perTokenF16 || !(fileBytes > 0)) return undefined;
  const trained = h.contextLength > 0 ? h.contextLength : 0;
  const gpuBytes = budget.unified ? budget.vram : Math.max(0, budget.vram - Math.max(0.5 * GB, budget.vram * 0.06));
  const types = Object.keys(KV_TYPES) as KvType[];
  const perToken = (t: KvType) => (perTokenF16 / 2) * KV_TYPES[t];
  const room = gpuBytes - fileBytes - OVERHEAD;
  const maxGpuContext = Object.fromEntries(types.map((t) => {
    let c = room > 0 ? Math.floor(room / perToken(t) / 1024) * 1024 : 0;
    if (trained) c = Math.min(c, trained);
    return [t, c];
  })) as Record<KvType, number>;
  const contexts = PROFILE_CONTEXTS.filter((c) => !trained || c <= trained);
  if (trained && !contexts.includes(trained)) contexts.push(trained);
  const rows = contexts.map((context) => {
    const kv = Object.fromEntries(types.map((t) => [t, Math.round(perToken(t) * context)])) as Record<KvType, number>;
    const fitsGpu = Object.fromEntries(types.map((t) => [t, fileBytes + kv[t] + OVERHEAD <= gpuBytes])) as Record<KvType, boolean>;
    return { context, kv, fitsGpu };
  });
  const goal = trained ? Math.min(want, trained) : want;
  const reach = types.find((t) => maxGpuContext[t] >= goal);
  const best = reach ?? types.reduce((a, b) => (maxGpuContext[b] > maxGpuContext[a] ? b : a), "f16" as KvType);
  return { perTokenF16, trainedContext: trained, weightsBytes: fileBytes, overheadBytes: OVERHEAD, gpuBytes, rows, maxGpuContext, suggest: { type: best, context: reach ? goal : maxGpuContext[best] } };
}

/** A fetch function (the global one in the app, a stub in tests). */
export type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal; redirect: "follow" }) => Promise<Response>;

/** Options for {@link fetchGgufHeader}. */
export interface HeaderFetchOptions {
  /** Request headers (the Hugging Face token when there is one). */
  headers?: Record<string, string>;
  /** Stops the requests. */
  signal?: AbortSignal;
  /** First request's size (default 2 MB); doubled while the header is cut, up to `maxBytes`. */
  firstBytes?: number;
  /** Never read more than this (default 32 MB: a big tokenizer's header is 10–20 MB). */
  maxBytes?: number;
  fetch?: FetchLike;
}

/**
 * Reads only the start of a remote GGUF file with range requests and parses its header. A server that ignores the
 * range is read only up to the limit, then the request is stopped.
 *
 * @param url - The file's download address.
 * @param fileSize - Its size, so the tensor sizes come out exact.
 * @param opts - Headers, limits, a fetch for tests.
 * @returns The parsed header, or why it could not be read (`truncated`: the header is bigger than `maxBytes`).
 */
export async function fetchGgufHeader(url: string, fileSize: number | undefined, opts: HeaderFetchOptions = {}): Promise<GgufMoeResult> {
  const f = opts.fetch ?? (fetch as unknown as FetchLike);
  const max = opts.maxBytes ?? 32 * 1024 ** 2;
  let want = Math.min(opts.firstBytes ?? 2 * 1024 ** 2, max);
  for (;;) {
    const buf = await readStart(f, url, want, opts);
    const r = readGgufMoeHeader(buf, fileSize);
    // Fewer bytes than asked: that is the whole file, so a cut header will not get longer.
    if (r.ok || r.error !== "truncated" || want >= max || buf.length < want) return r;
    want = Math.min(max, want * 4);
  }
}

/** The first `n` bytes of a file at `url`. */
async function readStart(f: FetchLike, url: string, n: number, opts: HeaderFetchOptions): Promise<Buffer> {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  opts.signal?.addEventListener("abort", stop, { once: true });
  try {
    const res = await f(url, { headers: { ...opts.headers, range: `bytes=0-${n - 1}` }, signal: ctrl.signal, redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const parts: Buffer[] = [];
    let got = 0;
    const reader = res.body.getReader();
    while (got < n) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(Buffer.from(value));
      got += value.length;
    }
    // A server that sent the whole file (200, no range): stop it here.
    if (got >= n) await reader.cancel().catch(() => undefined);
    return Buffer.concat(parts).subarray(0, n);
  } finally {
    opts.signal?.removeEventListener("abort", stop);
  }
}
