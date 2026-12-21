/**
 * Context memory (KV cache) profile per context size, docs/WORK_LIST.md r-20261220-93.
 * Pure: it only does arithmetic on the numbers it is given, so nothing is loaded and no model runs.
 *
 * Starting from the type the engine uses today (`q8_0` by default), it keeps that type when the context fits the
 * memory budget with a safety margin, and only steps down (`q8_0` to `q4_0`) when it would not fit. It never goes
 * up in memory use. A quantized V cache needs flash attention, so when flash attention is not available the
 * profile stays at `f16` and reports that the context does not fit.
 */
import type { ModelLoadSettings } from "./model-args.js";

/** The context memory types, best quality first. */
export type KvType = NonNullable<ModelLoadSettings["kv"]>;

const LADDER: readonly KvType[] = ["f16", "q8_0", "q4_0"];
/** Size of each type relative to f16 (llama.cpp block layouts: q8_0 = 8.5 bits, q4_0 = 4.5 bits per value). */
export const KV_SIZE_FACTOR: Record<KvType, number> = { f16: 1, q8_0: 8.5 / 16, q4_0: 4.5 / 16 };
/** Free memory kept after weights and context memory, GB (compute buffers, the desktop). */
export const KV_HEADROOM_GB = 1.5;
/** Only this share of the remaining memory may go to the context memory (conservative: estimates are rough). */
export const KV_BUDGET_SHARE = 0.9;
/**
 * Guess of the f16 context memory per 32K tokens, as a share of the weights' size, when the model's real figure is
 * unknown. Deliberately high (dense models; hybrid and MoE models need far less) so the guess errs on the safe side.
 */
export const KV_GUESS_PER_32K_OF_WEIGHTS = 0.8;

/** What the profile needs to know. */
export interface KvProfileInput {
  /** Memory the model may use, GB: free video memory, or free RAM for a CPU-only run. */
  budgetGb: number;
  /** The model file's size, GB. */
  weightsGb: number;
  /** The requested context window, tokens. */
  contextTokens: number;
  /** Measured f16 context memory per token, bytes. Unknown: guessed from the weights' size. */
  kvF16BytesPerToken?: number;
  /** The type to keep when it fits (default `q8_0`, what the engine uses now). */
  preferred?: KvType;
  /** False when this build or backend has no flash attention (default true). */
  flashAttnAvailable?: boolean;
}

/** The chosen profile. */
export interface KvProfile {
  kv: KvType;
  /** Whether flash attention should be on (always on for a quantized type, which needs it). */
  flashAttn: boolean;
  /** Estimated context memory at this type, GB. */
  kvGb: number;
  /** True when weights + context memory + headroom fit the budget at the chosen type. */
  fits: boolean;
  /** True when the type was lowered from the preferred one to make the context fit. */
  lowered: boolean;
  /** CLI arguments for the choice. */
  args: string[];
  /** Why, in both languages. */
  why: { he: string; en: string };
}

/**
 * Estimated context memory for a type.
 *
 * @param input - The model and context.
 * @param kv - The type.
 * @returns GB (0 for a missing or non-positive context).
 */
export function kvGbFor(input: Pick<KvProfileInput, "weightsGb" | "contextTokens" | "kvF16BytesPerToken">, kv: KvType): number {
  const tokens = Math.max(0, input.contextTokens);
  const f16Gb = input.kvF16BytesPerToken !== undefined && input.kvF16BytesPerToken > 0
    ? (input.kvF16BytesPerToken * tokens) / 1024 ** 3
    : (Math.max(0, input.weightsGb) * KV_GUESS_PER_32K_OF_WEIGHTS * tokens) / 32_768;
  return f16Gb * KV_SIZE_FACTOR[kv];
}

/**
 * Chooses the context memory type and flash attention for a context size.
 *
 * @param input - Budget, model size and requested context.
 * @returns The profile; `fits` is false when even 4-bit does not fit (the caller should lower the context).
 */
export function chooseKvProfile(input: KvProfileInput): KvProfile {
  const preferred = input.preferred ?? "q8_0";
  const fa = input.flashAttnAvailable !== false;
  const room = (input.budgetGb - input.weightsGb - KV_HEADROOM_GB) * KV_BUDGET_SHARE;
  const candidates = LADDER.slice(LADDER.indexOf(preferred)).filter((k) => fa || k === "f16");
  let kv: KvType = candidates[0] ?? "f16";
  let fits = false;
  for (const k of candidates) {
    kv = k;
    if (kvGbFor(input, k) <= room) {
      fits = true;
      break;
    }
  }
  const lowered = kv !== preferred && fits;
  const kvGb = Math.round(kvGbFor(input, kv) * 100) / 100;
  const flashAttn = fa && (kv !== "f16" || preferred === "f16");
  const args = ["--cache-type-k", kv, "--cache-type-v", kv];
  if (flashAttn) args.push("-fa", "on");
  const why = fits
    ? lowered
      ? { he: `ההקשר לא נכנס בזיכרון בסוג ${preferred}, לכן זיכרון ההקשר עבר ל-${kv} (בערך ${kvGb} GB).`, en: `The context does not fit at ${preferred}, so the context memory moved to ${kv} (about ${kvGb} GB).` }
      : { he: `ההקשר נכנס בזיכרון עם ${kv} (בערך ${kvGb} GB).`, en: `The context fits with ${kv} (about ${kvGb} GB).` }
    : { he: "ההקשר לא נכנס בזיכרון גם בסוג הקטן ביותר. כדאי להקטין את ההקשר או לבחור מודל קטן יותר.", en: "The context does not fit even at the smallest type. Lower the context or pick a smaller model." };
  return { kv, flashAttn, kvGb, fits, lowered, args, why };
}
