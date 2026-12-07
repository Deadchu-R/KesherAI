/**
 * The Gemini batch limit boxes (at once, per copy, characters per copy), in their own small module so Settings (and the research reader that includes its card)
 * can show them without loading the whole "Copy many" list (GeminiBatch.tsx, which is its own lazy chunk).
 */
import { useEffect, useState } from "react";
import { GEMINI_BATCH_LIMITS, type GeminiBatchLimits } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import "./gemini-batch.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/**
 * The owner's limits as small number boxes (items in progress at Gemini at once, items per copy, characters per copy). Raising a cap KesherAI set
 * itself is one edit: the new value is saved when the box loses focus or Enter is pressed. Used in the card and in Settings.
 *
 * @param p.onChange - Called after a save (the list reloads its slots).
 */
export function GeminiBatchLimit({ onChange }: { onChange?: () => void }) {
  const [lim, setLim] = useState<GeminiBatchLimits | null>(null);
  useEffect(() => void api<GeminiBatchLimits>("/api/gemini-batch/limits").then(setLim, () => undefined), []);
  if (!lim) return null;
  const save = (patch: Partial<GeminiBatchLimits>) => void api<GeminiBatchLimits>("/api/gemini-batch/limits", { method: "PUT", body: patch }).then((v) => { setLim(v); onChange?.(); }, (e) => toast((e as Error).message));
  const box = (k: keyof GeminiBatchLimits, label: string, r: { min: number; max: number }, step = 1) => (
    <label className="small gbatch-limit">
      <span>{label}</span>
      <input type="number" inputMode="numeric" min={r.min} max={r.max} step={step} defaultValue={lim[k]} key={`${k}-${lim[k]}`} onBlur={(e) => Number(e.target.value) !== lim[k] && save({ [k]: Number(e.target.value) })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} aria-label={label} />
    </label>
  );
  return (
    <div className="gbatch-tools" role="group" aria-label={L("מגבלות שליחה ל-Gemini", "Limits for sending to Gemini")}>
      {box("maxInFlight", L("מקסימום בו זמנית ב-Gemini", "Most at Gemini at once"), GEMINI_BATCH_LIMITS.maxInFlight)}
      {box("perCopy", L("מקסימום בהעתקה אחת", "Most per copy"), GEMINI_BATCH_LIMITS.perCopy)}
      {/* Older PCs (remote) send no budget: the box is left out there. */}
      {typeof lim.copyChars === "number" && box("copyChars", L("מקסימום תווים בהעתקה", "Most characters per copy"), GEMINI_BATCH_LIMITS.copyChars, 500)}
    </div>
  );
}
