/**
 * Plans how to run a mixture-of-experts GGUF model on one PC: which expert layers stay on the processor
 * (`--n-cpu-moe`), the context memory's type, flash attention, batch and threads, with a one-line reason in Hebrew
 * and English. Pure: it only does arithmetic on the header (gguf-moe.ts) and the machine's numbers, so nothing is
 * loaded and no model runs. The result is a starting point; the benchmark (later task) confirms it.
 */
import { isMoeHeader, type GgufMoeHeader } from "./gguf-moe.js";
import { loadSettingsArgs, type ModelLoadSettings } from "./model-args.js";

const GIB = 1024 ** 3;

/** What the model runs on. `apple` and `cpu` cannot split (shared memory / no GPU). */
export type MoeHardwareKind = "nvidia" | "amd" | "apple" | "cpu";

/** The machine. */
export interface MoeMachine {
  kind: MoeHardwareKind;
  /** Free video memory in GiB (ignored for `apple` and `cpu`). */
  vramGb: number;
  /** Free system memory in GiB (for `apple`: the shared memory). */
  ramGb: number;
  /** Logical processor threads. */
  cpuThreads: number;
}

/**
 * A detected hardware tier that may impose extra limits beyond raw VRAM/RAM sizes.
 * Used to cap dense-model GPU usage on cards whose full VRAM cannot safely be filled
 * (e.g. RTX 3090 SM86 24 GB with large system RAM, where Windows paging degrades perf).
 */
export interface HardwareProfile {
  /** Compute capability (NVIDIA SM version), when known. */
  computeCap?: number;
  /** Total VRAM in GiB (not free). */
  vramTotalGb: number;
  /** Total system RAM in GiB. */
  ramTotalGb: number;
  /** Maximum VRAM in GiB that dense models should use on this profile. Undefined means no cap. */
  denseVramCapGb?: number;
}

/**
 * Detects a hardware profile from raw hardware numbers and applies known tier rules.
 * Currently recognizes RTX 3090-class (SM86, ~24 GB VRAM) machines with ≥90 GB system RAM
 * and caps dense GPU layers at 22.5 GB to avoid Windows paging-induced slowdowns.
 *
 * @param gpu - The primary GPU's total VRAM in bytes and optional compute capability.
 * @param ramTotalBytes - Total system RAM in bytes.
 * @returns The detected profile.
 */
export function detectHardwareProfile(
  gpu: { vramTotal: number; computeCap?: number } | undefined,
  ramTotalBytes: number,
): HardwareProfile {
  const vramTotalGb = gpu ? Math.round((gpu.vramTotal / GIB) * 10) / 10 : 0;
  const ramTotalGb = Math.round((ramTotalBytes / GIB) * 10) / 10;
  const computeCap = gpu?.computeCap;
  // RTX 3090 / SM86 / 24 GB class with large system RAM: cap dense models at 22.5 GB.
  const isRtx3090Class =
    computeCap !== undefined &&
    computeCap >= 8.6 &&
    computeCap < 8.9 &&
    vramTotalGb >= 23 &&
    vramTotalGb <= 25;
  const denseVramCapGb = isRtx3090Class && ramTotalGb >= 90 ? 22.5 : undefined;
  return { computeCap, vramTotalGb, ramTotalGb, denseVramCapGb };
}

/** What to plan for. */
export interface MoeOffloadOptions {
  /** Context tokens wanted (default 16384). */
  ctx?: number;
  /** Also emit `-ot` (the same split as a tensor pattern) instead of `--n-cpu-moe`, for engines without the latter. */
  useOverride?: boolean;
  /** The engine build takes `--moe-cache-mib` ({@link supportsMoeCache}): never set for one that does not, it would not start. */
  moeCache?: boolean;
}

/** The smallest expert cache worth asking for, in MiB. */
const MOE_CACHE_MIN_MIB = 256;

/**
 * Whether this engine build takes `--moe-cache-mib` (experts that stay in system memory, cached in video memory).
 *
 * @param help - `llama-server --help` ("" when it could not be read: then no).
 */
export function supportsMoeCache(help: string): boolean {
  return /(^|[\s,])--moe-cache-mib\b/.test(help);
}

/** The plan. */
export interface MoeOffloadPlan {
  /** True for a model with several experts per layer. */
  moe: boolean;
  /** Expert layers kept on the processor; 0 = everything on the GPU (or no split possible). */
  nCpuMoe: number;
  /** llama-server flags, ready to append. */
  flags: string[];
  /** The same as per-model settings (what `engines.modelSettings` stores). */
  settings: ModelLoadSettings;
  /** False when the model does not fit comfortably (RAM short: weights would stream from the disk). */
  fits: boolean;
  /** One line, why. */
  reason: { he: string; en: string };
}

/** Video memory kept free for the driver, the display and the compute buffers. */
const GPU_RESERVE_GB = 2;
/** System memory kept free for the system and the app. */
const RAM_RESERVE_GB = 6;

/**
 * The context memory's size in bytes for `ctx` tokens at 2 (f16) or 1 (q8_0) bytes per value.
 *
 * @param h - The header.
 * @param ctx - Tokens.
 * @param bytesPerValue - 2 for f16, 1 for q8_0.
 * @returns Bytes; 0 when the header has no attention sizes.
 */
function kvBytes(h: GgufMoeHeader, ctx: number, bytesPerValue: number): number {
  if (!h.headCount || !h.embeddingLength) return 0;
  const headDim = h.embeddingLength / h.headCount;
  return 2 * h.blockCount * h.headCountKv * headDim * ctx * bytesPerValue;
}

/** Formats a size in GiB with one decimal. */
const gb = (bytes: number): string => (bytes / GIB).toFixed(1);

/** `-ot` pattern that keeps the experts of layers 0..n-1 on the processor (what `--n-cpu-moe n` does). */
function overridePattern(n: number): string {
  const layers = Array.from({ length: n }, (_, i) => i).join("|");
  return `blk\\.(${layers})\\.ffn_.*_exps\\.=CPU`;
}

/**
 * Plans the offload of one model on one machine.
 *
 * @param h - The model's header (readGgufMoeHeader), with sizes (pass the file size when reading).
 * @param m - The machine's free memory and threads.
 * @param opts - Context wanted, `-ot` instead of `--n-cpu-moe`.
 * @returns The flags and the reason. A dense model, Apple and CPU-only get no split.
 */
export function planMoeOffload(h: GgufMoeHeader, m: MoeMachine, opts: MoeOffloadOptions = {}): MoeOffloadPlan {
  const ctx = opts.ctx ?? 16384;
  const moe = isMoeHeader(h);
  const settings: ModelLoadSettings = { ctx };
  const extra: string[] = [];
  const threads = Math.max(1, Math.floor(m.cpuThreads / 2));
  const done = (nCpuMoe: number, fits: boolean, he: string, en: string): MoeOffloadPlan => {
    if (nCpuMoe > 0) {
      if (opts.useOverride) extra.push("-ot", overridePattern(nCpuMoe));
      else settings.cpuMoe = nCpuMoe;
      extra.push("-b", "2048", "-ub", "2048");
    }
    if (m.kind === "cpu" || nCpuMoe > 0) extra.push("-t", String(threads));
    if (extra.length) settings.extra = extra;
    const flags: string[] = [];
    if (m.kind === "cpu") flags.push("-ngl", "0");
    return { moe, nCpuMoe, flags: [...flags, ...loadSettingsArgs(settings)], settings, fits, reason: { he, en } };
  };

  // Context memory type: q8_0 halves it; needed for a long context or when f16 would take a big share of the card.
  const memory = m.kind === "apple" || m.kind === "cpu" ? m.ramGb : m.vramGb;
  const f16 = kvBytes(h, ctx, 2);
  if (f16 > 0 && (ctx >= 32768 || f16 > 0.15 * memory * GIB)) settings.kv = "q8_0";
  const kv = settings.kv === "q8_0" ? kvBytes(h, ctx, 1) : f16;
  if (m.kind !== "cpu") settings.flash = "on";

  const ramBudget = (m.ramGb - RAM_RESERVE_GB) * GIB;
  if (m.kind === "cpu" || m.kind === "apple") {
    const fits = h.totalBytes + kv <= ramBudget;
    const where = m.kind === "apple" ? { he: "בזיכרון המשותף", en: "in unified memory" } : { he: "על המעבד", en: "on the processor" };
    return done(
      0,
      fits,
      fits
        ? `${where.he}: ${gb(h.totalBytes + kv)} GB מתוך ${gb(ramBudget)} GB פנויים; אין פיצול (${m.kind === "apple" ? "זיכרון משותף" : "אין כרטיס מסך"}).`
        : `המודל (${gb(h.totalBytes + kv)} GB) גדול מהזיכרון הפנוי (${gb(ramBudget)} GB); יקרא מהדיסק לאט. מומלץ קוונטיזציה קטנה יותר.`,
      fits
        ? `${gb(h.totalBytes + kv)} GB of ${gb(ramBudget)} GB free ${where.en}; no split (${m.kind === "apple" ? "shared memory" : "no GPU"}).`
        : `The model (${gb(h.totalBytes + kv)} GB) is bigger than the free memory (${gb(ramBudget)} GB); it would stream from disk, slowly. Try a smaller quantization.`,
    );
  }

  const gpuBudget = m.vramGb * GIB - GPU_RESERVE_GB * GIB - kv;
  if (!moe) {
    const fits = h.totalBytes <= gpuBudget;
    return done(
      0,
      fits,
      fits ? "מודל צפוף (לא MoE): נכנס כולו בכרטיס המסך." : "מודל צפוף (לא MoE): לא נכנס כולו בכרטיס; חלק מהשכבות יעברו למעבד (-ngl).",
      fits ? "Dense model (not MoE): fits entirely on the GPU." : "Dense model (not MoE): does not fit on the GPU; some layers go to the processor (-ngl).",
    );
  }
  if (h.totalBytes <= gpuBudget) {
    return done(0, true, `כל המודל (${gb(h.totalBytes)} GB) נכנס בכרטיס המסך; אין צורך בפיצול.`, `The whole model (${gb(h.totalBytes)} GB) fits on the GPU; no offload needed.`);
  }

  // Attention and the other non-expert weights stay on the GPU; experts fill what is left, layer by layer.
  const perLayer = h.expertBytes / h.blockCount;
  const roomForExperts = gpuBudget - h.nonExpertBytes;
  const onGpu = perLayer > 0 ? Math.max(0, Math.min(h.blockCount, Math.floor(roomForExperts / perLayer))) : 0;
  const nCpuMoe = h.blockCount - onGpu;
  const cpuBytes = nCpuMoe * perLayer;
  const fits = cpuBytes <= ramBudget && roomForExperts >= 0;
  // A tenth of the experts' size, only from the video memory no whole layer could use: the split stays as it is.
  const cacheMib = opts.moeCache && fits && nCpuMoe > 0 ? Math.floor(Math.min(h.expertBytes / 10, roomForExperts - onGpu * perLayer) / 1024 ** 2) : 0;
  if (cacheMib >= MOE_CACHE_MIN_MIB) extra.push("--moe-cache-mib", String(cacheMib));
  const cached = cacheMib >= MOE_CACHE_MIN_MIB ? { he: ` ${cacheMib} MiB פנויים בכרטיס ישמשו מטמון למומחים.`, en: ` ${cacheMib} MiB of free video memory caches experts.` } : { he: "", en: "" };
  const he = fits
    ? `${onGpu} מתוך ${h.blockCount} שכבות מומחים בכרטיס (${gb(onGpu * perLayer + h.nonExpertBytes)} GB), ${nCpuMoe} בזיכרון המערכת (${gb(cpuBytes)} GB מתוך ${gb(ramBudget)} GB פנויים).`
    : `אין מספיק זיכרון: ${gb(cpuBytes)} GB של מומחים צריכים לשבת בזיכרון המערכת (${gb(ramBudget)} GB פנויים). המודל יקרא מהדיסק לאט.`;
  const en = fits
    ? `${onGpu} of ${h.blockCount} expert layers on the GPU (${gb(onGpu * perLayer + h.nonExpertBytes)} GB), ${nCpuMoe} in system memory (${gb(cpuBytes)} GB of ${gb(ramBudget)} GB free).`
    : `Not enough memory: ${gb(cpuBytes)} GB of experts must sit in system memory (${gb(ramBudget)} GB free). The model would stream from disk, slowly.`;
  return done(nCpuMoe, fits, he + cached.he, en + cached.en);
}
