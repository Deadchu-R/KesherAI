/** The context memory types (`--cache-type-k/v`). */
export type KvTypeName = "f16" | "q8_0" | "q4_0";

/** What `GET /api/models/kv-profile` answers. */
export interface KvProfileView {
  perTokenF16: number;
  trainedContext: number;
  weightsBytes: number;
  gpuBytes: number;
  rows: Array<{ context: number; kv: Record<KvTypeName, number>; fitsGpu: Record<KvTypeName, boolean> }>;
  maxGpuContext: Record<KvTypeName, number>;
  suggest: { type: KvTypeName; context: number };
  /** The cache type saved for this file. */
  current: KvTypeName;
}

const GB = 1024 ** 3;

/**
 * A context size as people say it: 4096 → "4K", 131072 → "128K", 1048576 → "1M".
 *
 * @param tokens - Tokens.
 * @returns The short label.
 */
export function ctxLabel(tokens: number): string {
  if (tokens >= 1 << 20 && tokens % (1 << 20) === 0) return `${tokens / (1 << 20)}M`;
  if (tokens % 1024 === 0) return `${tokens / 1024}K`;
  return tokens.toLocaleString("en-US");
}

/**
 * Bytes as GB with one decimal (two under 1 GB).
 *
 * @param bytes - Bytes.
 * @returns e.g. "4.0 GB", "0.53 GB".
 */
export function kvGb(bytes: number): string {
  const g = bytes / GB;
  return `${g < 1 ? g.toFixed(2) : g.toFixed(1)} GB`;
}

const NAMES: Record<KvTypeName, [string, string]> = { f16: ["16 ביט", "16-bit"], q8_0: ["8 ביט", "8-bit"], q4_0: ["4 ביט", "4-bit"] };

/**
 * The line under the table: what the suggestion is and why.
 *
 * @param p - The profile.
 * @returns Hebrew and English.
 */
export function suggestLine(p: Pick<KvProfileView, "suggest" | "maxGpuContext">): { he: string; en: string } {
  const [he, en] = NAMES[p.suggest.type];
  if (p.suggest.context === 0) return { he: "המודל עצמו גדול מכרטיס המסך: הוא ירוץ בחלקו מהזיכרון הרגיל, בכל גודל הקשר.", en: "The model itself is bigger than the graphics card: it runs partly from system memory at any context size." };
  const max16 = p.maxGpuContext.f16;
  if (p.suggest.type === "f16") return { he: `הצעה: ${ctxLabel(p.suggest.context)} ב־16 ביט נכנס כולו לכרטיס המסך (עד ${ctxLabel(max16)}).`, en: `Suggestion: ${ctxLabel(p.suggest.context)} at 16-bit stays on the graphics card (up to ${ctxLabel(max16)}).` };
  return {
    he: `הצעה: ${ctxLabel(p.suggest.context)} ב־${he}. ${max16 ? `ב־16 ביט נכנס רק עד ${ctxLabel(max16)}.` : "ב־16 ביט לא נכנס בכלל."}`,
    en: `Suggestion: ${ctxLabel(p.suggest.context)} at ${en}. ${max16 ? `At 16-bit only up to ${ctxLabel(max16)} fits.` : "At 16-bit nothing fits."}`,
  };
}
