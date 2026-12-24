/**
 * The one-line result of "Tune for this PC" on a model card (Models), as plain text in Hebrew and English. Pure, so
 * a test covers the wording and the card and the dialog show the same line.
 */

/** A saved tuning, as `GET /api/models/moe-tune` returns it (the part the line needs). */
export interface MoeTuningView {
  build: string;
  nCpuMoe: number;
  source: "plan" | "sweep";
  tg?: number;
  fits: boolean;
}

/**
 * The result line.
 *
 * @param t - The saved tuning.
 * @param build - The engine build now installed (a different one means the numbers may be old).
 * @param he - True for Hebrew.
 */
export function moeTuneLine(t: MoeTuningView, build: string, he: boolean): string {
  const layers = t.nCpuMoe;
  const parts: string[] = [];
  if (t.source === "sweep" && t.tg) parts.push(he ? `מותאם למחשב הזה: ${t.tg} טוקנים/שנ׳ בכתיבה, ${layers} שכבות מומחים על המעבד (נמדד)` : `Tuned for this PC: ${t.tg} tokens/s writing, ${layers} expert layers on the processor (measured)`);
  else parts.push(he ? `תוכנן למחשב הזה: ${layers} שכבות מומחים על המעבד (לא נמדד)` : `Planned for this PC: ${layers} expert layers on the processor (not measured)`);
  if (!t.fits) parts.push(he ? "ייתכן שהמודל לא נכנס בזיכרון" : "the model may not fit in memory");
  if (t.build !== build && build !== "unknown") parts.push(he ? "גרסת המנוע השתנתה, כדאי למדוד שוב" : "the engine build changed, measure again");
  return parts.join(" · ");
}

/** One catalog row as `GET /api/models/moe-catalog` returns it (the part the card shows). */
export interface MoeCatalogView {
  id: string;
  name: string;
  repo: string;
  quant: string;
  filePattern: string;
  parts: number;
  sizeGb: number;
  totalB: number;
  activeB: number;
  license: string;
  licenseOpen: boolean;
  note: { en: string; he: string };
  needsOffload: boolean;
  tooBig: boolean;
}

/**
 * The fit badge of a catalog row: which kind (for the colour) and its words.
 *
 * @param r - The row, marked for this computer.
 * @param he - True for Hebrew.
 * @returns `bad` when it does not fit even with RAM, `warn` when the experts must be offloaded to RAM, else `good`.
 */
export function moeCatalogBadge(r: Pick<MoeCatalogView, "needsOffload" | "tooBig">, he: boolean): { kind: "good" | "warn" | "bad"; text: string } {
  if (r.tooBig) return { kind: "bad", text: he ? "גדול מדי למחשב הזה" : "Too big for this PC" };
  if (r.needsOffload) return { kind: "warn", text: he ? "דורש העברת מומחים ל-RAM" : "Needs offload" };
  return { kind: "good", text: he ? "נכנס בזיכרון הכרטיס" : "Fits in video memory" };
}

/**
 * The size line of a catalog row, e.g. `35.2 GB · UD-Q4_K_M · 35B total, 3.8B active` (one file) or with `4 files`.
 *
 * @param r - The row.
 * @param he - True for Hebrew.
 */
export function moeCatalogSize(r: Pick<MoeCatalogView, "sizeGb" | "quant" | "parts" | "totalB" | "activeB">, he: boolean): string {
  const files = r.parts > 1 ? ` · ${r.parts} ${he ? "קבצים" : "files"}` : "";
  return `${r.sizeGb} GB · ${r.quant}${files} · ${r.totalB}B ${he ? "סה״כ" : "total"}, ${r.activeB}B ${he ? "פעילים" : "active"}`;
}

/** One download job, as far as a catalog row needs it. */
export interface MoeJob {
  status: string;
  received: number;
  total?: number;
  hub?: { repo: string; path: string };
}

/**
 * Where a catalog model's download stands, over all its files.
 *
 * @param r - The row.
 * @param jobs - `GET /api/downloads`.
 * @returns "none" (nothing running or done), "busy" with the percent of the catalog's size, or "done" (every file).
 */
export function moeDownloadState(r: Pick<MoeCatalogView, "repo" | "filePattern" | "parts" | "sizeGb">, jobs: readonly MoeJob[]): { state: "none" | "done" } | { state: "busy"; percent: number } {
  const re = new RegExp(r.filePattern);
  const mine = jobs.filter((j) => j.hub?.repo === r.repo && re.test(j.hub.path) && j.status !== "failed" && j.status !== "cancelled");
  if (!mine.length) return { state: "none" };
  if (mine.filter((j) => j.status === "done").length >= r.parts) return { state: "done" };
  const got = mine.reduce((n, j) => n + j.received, 0);
  return { state: "busy", percent: Math.min(99, Math.floor((got / (r.sizeGb * 1024 ** 3)) * 100)) };
}
