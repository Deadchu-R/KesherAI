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
