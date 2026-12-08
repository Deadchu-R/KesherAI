/**
 * Presets for the context memory's type (KV cache) and for speculative decoding (draft / MTP), docs/WORK_LIST.md #58 M5.
 * Pure: it only reads numbers and the text of `llama-server --help`, so nothing is loaded and no model runs.
 *
 * - KV: 8-bit (`q8_0`) is the default advice for a long context (it halves the context memory at almost no loss);
 *   4-bit (`q4_0`) is allowed but always comes with a quality warning.
 * - MTP (multi-token prediction): only when this engine build's `--help` shows `draft-mtp`, and only for a file with
 *   an MTP head. Never guessed by build number. (The engine already turns it on by itself with 2 tokens; this lets a
 *   model choose another number.)
 */
import { checkLoadSettings, type ModelLoadSettings } from "./model-args.js";

/** A line in both languages. */
export interface KvText {
  he: string;
  en: string;
}

/** The context size (tokens) from which the 8-bit context memory is advised. */
export const KV_Q8_FROM_CTX = 16384;

/**
 * The advice for the context memory's type.
 *
 * @param ctx - The context window in tokens (undefined = the engine's own).
 * @returns `q8_0` with a reason for a long context, `undefined` (leave automatic) otherwise.
 */
export function kvAdvice(ctx: number | undefined): { kv?: "q8_0"; why: KvText } {
  if (ctx !== undefined && ctx >= KV_Q8_FROM_CTX) {
    return { kv: "q8_0", why: { he: "הקשר ארוך: זיכרון הקשר של 8 ביט חוסך בערך חצי מהזיכרון כמעט בלי אובדן איכות.", en: "Long context: an 8-bit context memory saves about half the memory with almost no loss in quality." } };
  }
  return { why: { he: "הקשר קצר: אין צורך לשנות את סוג זיכרון ההקשר.", en: "Short context: no need to change the context memory's type." } };
}

/**
 * The warning that goes with a choice of context memory type.
 *
 * @param kv - The chosen type.
 * @returns A warning for 4-bit, nothing for the others.
 */
export function kvWarning(kv: ModelLoadSettings["kv"]): KvText | undefined {
  if (kv !== "q4_0") return undefined;
  return { he: "4 ביט חוסך הכי הרבה זיכרון אבל פוגע באיכות: בעיקר בהקשר ארוך, בקוד ובעברית. מומלץ 8 ביט, ו-4 ביט רק כשאין ברירה.", en: "4-bit saves the most memory but hurts quality, mostly on long context, code and Hebrew. 8-bit is advised; use 4-bit only when nothing else fits." };
}

/** What the engine build says it can do, read from its `--help` text. */
export interface SpecSupport {
  /** `--spec-type` exists (speculative decoding of any kind). */
  specType: boolean;
  /** The help names the `draft-mtp` type (multi-token prediction, a model's own extra head). */
  mtp: boolean;
}

/**
 * Reads the speculative-decoding flags out of `llama-server --help`.
 *
 * @param help - The help text ("" when it could not be read: then nothing is supported).
 */
export function parseSpecSupport(help: string): SpecSupport {
  return { specType: /(^|\s)--spec-type\b/.test(help), mtp: /\bdraft-mtp\b/.test(help) };
}

/** How many tokens the model guesses ahead that the choices offer (the engine's own automatic value is 2). */
export const MTP_CHOICES = [2, 3, 4] as const;

/**
 * The speculative-decoding arguments of a per-model choice, or why there are none. The engine already turns MTP on by
 * itself for a model file with an MTP head (llamacpp.ts `mtpArgs`, 2 tokens); this is for choosing another number, and
 * it only ever applies to a file that has the head and to a build whose `--help` shows `draft-mtp`.
 *
 * @param support - What `--help` showed.
 * @param mtpHead - The model file has an MTP head.
 * @param n - Tokens to guess ahead (one of {@link MTP_CHOICES}).
 */
export function draftPreset(support: SpecSupport, mtpHead: boolean, n: number): { extra: string[]; why: KvText } | { extra?: undefined; why: KvText } {
  if (!support.specType || !support.mtp) return { why: { he: "גרסת המנוע הזאת לא מראה תמיכה ב-MTP בעזרה שלה, אז לא מוגדר.", en: "This engine build does not show MTP support in its help, so nothing is set." } };
  if (!mtpHead) return { why: { he: "לקובץ הזה אין ראש MTP, אז אין ממה לנחש מראש.", en: "This file has no MTP head, so there is nothing to guess ahead with." } };
  if (!(MTP_CHOICES as readonly number[]).includes(n)) return { why: { he: "מספר הטוקנים לא נתמך.", en: "That number of tokens is not offered." } };
  return { extra: ["--spec-type", "draft-mtp", "--spec-draft-n-max", String(n)], why: { he: `ל-MTP יש ראש במודל והמנוע תומך: ניחוש של ${n} טוקנים קדימה.`, en: `The model has an MTP head and the engine supports it: guessing ${n} tokens ahead.` } };
}

/**
 * Takes the speculative-decoding arguments out of an arguments list (the type and its count, with their values).
 *
 * @param extra - The extra arguments.
 */
export function withoutSpec(extra: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < extra.length; i++) {
    if (extra[i] === "--spec-type" || extra[i] === "--spec-draft-n-max") i++;
    else out.push(extra[i]!);
  }
  return out;
}

/**
 * The tokens-ahead number a list of arguments sets with `draft-mtp`, if any.
 *
 * @param extra - The extra arguments.
 */
export function mtpChoiceOf(extra: readonly string[]): number | undefined {
  const t = extra.indexOf("--spec-type");
  if (t < 0 || extra[t + 1] !== "draft-mtp") return undefined;
  const n = Number(extra[extra.indexOf("--spec-draft-n-max") + 1]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** What the presets decided. */
export interface KvDraftResult {
  settings: ModelLoadSettings;
  /** One line per change or per refusal, in both languages. */
  notes: KvText[];
}

/**
 * Applies the KV advice and, when asked, the MTP choice to a model's load settings. Keeps every other field, and a KV
 * type the user chose themselves (a chosen type is never replaced; 4-bit only gets its warning).
 *
 * @param s - The model's settings now.
 * @param o - `support`: what `--help` showed; `mtpHead`: the file has an MTP head; `mtp`: tokens ahead to set (undefined: leave the engine's automatic choice).
 * @returns The new settings (checked with `checkLoadSettings`; the old ones when the check fails) and the notes.
 */
export function applyKvDraftPreset(s: ModelLoadSettings, o: { support: SpecSupport; mtpHead: boolean; mtp?: number }): KvDraftResult {
  const notes: KvText[] = [];
  let next: ModelLoadSettings = { ...s };
  if (s.kv === undefined) {
    const a = kvAdvice(s.ctx);
    if (a.kv) next = { ...next, kv: a.kv };
    notes.push(a.why);
  } else {
    const w = kvWarning(s.kv);
    if (w) notes.push(w);
  }
  if (o.mtp !== undefined) {
    const d = draftPreset(o.support, o.mtpHead, o.mtp);
    if (d.extra) next = { ...next, extra: [...withoutSpec(next.extra ?? []), ...d.extra] };
    notes.push(d.why);
  }
  return checkLoadSettings(next) ? { settings: s, notes } : { settings: next, notes };
}
