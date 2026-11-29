/**
 * The gate's model manifest (WORK_LIST "model manifest", research r-20261129-21 task 1–2): for each model the gate may
 * load, what kind of work it does, about how much graphics memory it takes and how long it takes to load, so the gate
 * can say "loading X (~40 s)" at once and refuse a load that cannot fit before it starts.
 *
 * The memory figure is a deliberately simple estimate (documented below), good enough to say "will not fit"; it is not
 * a promise. Load times are the ones measured on this computer when there are any (auto-model.ts), else an estimate.
 */
import type { GateStepKind, GateText } from "@kesher/shared";
import { loadSeconds } from "../helper-model.js";

/** The kinds a model can have (the same as a plan step's kinds). */
export const MODEL_KINDS: readonly GateStepKind[] = ["chat", "code", "image", "music", "video", "vision"];

/** Kinds made by a generation tool, whose model is unloaded right after its step. */
export const MEDIA_KINDS: ReadonlySet<GateStepKind> = new Set(["image", "music", "video"]);

/** One model the gate knows. */
export interface ManifestEntry {
  /** The name the planner and the chat use (a file's short name, or the tool's kind for media). */
  name: string;
  kind: GateStepKind;
  /** About how much graphics memory it takes while loaded (MB). */
  vramMb: number;
  /** About how long its load takes (seconds): measured on this computer, else estimated. */
  loadSec: number;
  /** Whether the load time was measured here. */
  measured: boolean;
  /** For a local chat/code file: its path (loaded as the main model). */
  path?: string;
  /** For media: the chat tool that runs it (generate_image, make_music, generate_video). */
  tool?: string;
  /** Loaded now. */
  loaded?: boolean;
}

/**
 * How much more than its file a model takes once loaded, by quantization (the compute buffers of the runtime grow a
 * little for the lower-bit formats, which dequantize on the fly). 1.08 for 2–5 bit, 1.05 for 6–8 bit, 1.03 for 16/32.
 *
 * @param fileName - The model's file name (its quantization is read from it: Q4_K_M, IQ3_XS, Q8_0, F16…).
 * @returns The factor.
 */
export function quantFactor(fileName: string): number {
  const q = /(?:^|[-_.])(I?Q(\d)|F16|BF16|F32)/i.exec(fileName);
  if (!q) return 1.08;
  if (!q[2]) return 1.03;
  return Number(q[2]) >= 6 ? 1.05 : 1.08;
}

/**
 * The context's memory (KV cache) per 1 000 tokens, by model size: bigger models have more layers and heads. Measured
 * points it rounds: a 2B ≈ 60 MB, a 9B ≈ 120 MB, a 27B ≈ 190 MB per 1K tokens at f16.
 *
 * @param fileMb - The file's size (MB).
 * @returns MB per 1 000 tokens.
 */
export function kvMbPer1k(fileMb: number): number {
  if (fileMb <= 4096) return 64;
  if (fileMb <= 10_240) return 128;
  if (fileMb <= 20_480) return 192;
  return 256;
}

/**
 * About how much graphics memory a model file takes when loaded: the file × {@link quantFactor} + the context's KV
 * cache ({@link kvMbPer1k} × ctx / 1000) + 300 MB for the runtime itself.
 *
 * @param fileBytes - The file's size.
 * @param fileName - Its name (for the quantization).
 * @param ctxTokens - The context it is loaded with.
 * @returns MB, rounded.
 */
export function estimateVramMb(fileBytes: number, fileName: string, ctxTokens: number): number {
  const fileMb = fileBytes / 1024 ** 2;
  return Math.round(fileMb * quantFactor(fileName) + (kvMbPer1k(fileMb) * Math.max(0, ctxTokens)) / 1000 + 300);
}

/**
 * The kind of a chat model file, from its name: `code` for coder models, `vision` for VL models, else `chat`.
 *
 * @param name - The file or model name.
 * @returns The kind.
 */
export function kindOfModel(name: string): GateStepKind {
  if (/coder|codestral|devstral|starcoder|code[-_]?llama|\bcode\b/i.test(name)) return "code";
  if (/[-_.]vl[-_.\d]|vision|llava/i.test(name)) return "vision";
  return "chat";
}

/** Defaults for media models run by a tool: their memory and load time, until measured (rough, from the PC). */
export const MEDIA_DEFAULTS: Record<"image" | "music" | "video", { tool: string; vramMb: number; loadSec: number }> = {
  image: { tool: "generate_image", vramMb: 9000, loadSec: 20 },
  music: { tool: "make_music", vramMb: 7000, loadSec: 25 },
  video: { tool: "generate_video", vramMb: 16_000, loadSec: 45 },
};

/** One local chat model file as the manifest reads it. */
export interface ManifestFile {
  name: string;
  path: string;
  sizeBytes: number;
  /** Measured load time on this computer (seconds), when known. */
  loadSec?: number;
  loaded?: boolean;
}

/**
 * Builds the manifest: one entry per local chat/code/vision file and one per media tool the chat has.
 *
 * @param files - The local chat model files.
 * @param tools - The chat's tool names (a media entry is added only when its tool is there).
 * @param ctxTokens - The context chat models are loaded with.
 * @returns The entries.
 */
export function buildManifest(files: readonly ManifestFile[], tools: readonly string[], ctxTokens: number): ManifestEntry[] {
  const out: ManifestEntry[] = files.map((f) => ({
    name: f.name,
    kind: kindOfModel(f.name),
    vramMb: estimateVramMb(f.sizeBytes, f.name, ctxTokens),
    loadSec: f.loadSec ?? loadSeconds(f.sizeBytes / 1024 ** 3),
    measured: f.loadSec !== undefined,
    path: f.path,
    ...(f.loaded !== undefined ? { loaded: f.loaded } : {}),
  }));
  for (const kind of ["image", "music", "video"] as const) {
    const d = MEDIA_DEFAULTS[kind];
    if (tools.includes(d.tool)) out.push({ name: kind, kind, vramMb: d.vramMb, loadSec: d.loadSec, measured: false, tool: d.tool });
  }
  return out;
}

/** What {@link preflight} found. */
export interface Preflight {
  ok: boolean;
  /** What the model needs, with the safety margin (MB). */
  needMb: number;
  /** Free now (MB). */
  freeMb: number;
  /** Free once the models KesherAI itself has loaded are unloaded (MB). */
  freeAfterMb: number;
  /** Whether unloading KesherAI's own models is needed (and enough). */
  unloadFirst: boolean;
}

/** Memory kept free beside a load (MB), for the desktop and the driver. */
export const VRAM_MARGIN_MB = 512;

/**
 * Checks a load against the free graphics memory before it starts.
 *
 * @param entry - The model.
 * @param freeMb - Free graphics memory now (MB); undefined (no reading, e.g. no NVIDIA card) lets the load go.
 * @param ownMb - Memory taken by models KesherAI loaded itself and may unload first (MB).
 * @returns Whether it fits, and whether only after unloading KesherAI's own models.
 */
export function preflight(entry: Pick<ManifestEntry, "vramMb">, freeMb: number | undefined, ownMb = 0): Preflight {
  const needMb = entry.vramMb + VRAM_MARGIN_MB;
  if (freeMb === undefined) return { ok: true, needMb, freeMb: -1, freeAfterMb: -1, unloadFirst: false };
  const freeAfterMb = freeMb + Math.max(0, ownMb);
  if (freeMb >= needMb) return { ok: true, needMb, freeMb, freeAfterMb, unloadFirst: false };
  return { ok: freeAfterMb >= needMb, needMb, freeMb, freeAfterMb, unloadFirst: freeAfterMb >= needMb };
}

/**
 * The "smaller model" choice of a busy PC (Roee 29.11 14:09): the next smaller model of the same kind that fits the
 * free graphics memory (KesherAI's own loaded models counted as free, they are unloaded first). The biggest one that
 * fits is taken: the least quality given up. With no memory reading every smaller one "fits".
 *
 * @param entry - The step's model now.
 * @param models - The manifest.
 * @param freeMb - Free graphics memory now (MB), or undefined.
 * @param ownMb - KesherAI's own loaded models (MB).
 * @returns The model, or why there is none (both languages).
 */
export function pickSmaller(entry: ManifestEntry, models: readonly ManifestEntry[], freeMb: number | undefined, ownMb = 0): { entry: ManifestEntry } | { why: GateText } {
  const smaller = models.filter((m) => m.kind === entry.kind && m.name !== entry.name && m.vramMb < entry.vramMb).sort((a, b) => b.vramMb - a.vramMb);
  if (!smaller.length) return { why: { he: `אין במחשב מודל ${entry.kind} קטן יותר`, en: `No smaller ${entry.kind} model on this PC` } };
  const fits = smaller.find((m) => preflight(m, freeMb, ownMb).ok);
  if (fits) return { entry: fits };
  const least = smaller.at(-1)!;
  const gb = (mb: number) => `${(Math.max(0, mb) / 1024).toFixed(1)} GB`;
  const pf = preflight(least, freeMb, ownMb);
  return { why: { he: `גם הקטן ביותר (${least.name}) צריך ${gb(pf.needMb)}; פנוי ${gb(pf.freeAfterMb)}`, en: `Even the smallest (${least.name}) needs ${gb(pf.needMb)}; ${gb(pf.freeAfterMb)} free` } };
}
