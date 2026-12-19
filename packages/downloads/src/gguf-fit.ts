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
