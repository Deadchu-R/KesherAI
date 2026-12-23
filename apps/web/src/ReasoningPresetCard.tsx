/**
 * Models → Chat: opt-in math/reasoning preset selector. Choosing "none" (the default) changes nothing. A 14B+ reasoning
 * model on an 8-24 GB card shows a KV-cache spillover warning (long thinking grows the cache past the card).
 */
import { useEffect, useState } from "react";
import { REASONING_PRESETS, kvSpilloverWarning } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The "Math / reasoning preset" card. */
export function ReasoningPresetCard() {
  const [vramGb, setVramGb] = useState(0);
  const [id, setId] = useState("");
  useEffect(() => {
    void api<{ gpus: Array<{ vramTotal: number }> }>("/api/hardware").then(
      (h) => setVramGb(Math.max(0, ...h.gpus.map((g) => g.vramTotal)) / 1024 ** 3),
      () => undefined,
    );
  }, []);
  const preset = REASONING_PRESETS.find((p) => p.id === id);
  const warn = preset ? kvSpilloverWarning(preset, vramGb) : null;
  return (
    <section className="card stack" aria-label={L("מצב חשיבה ומתמטיקה", "Math / reasoning preset")}>
      <label className="stack">
        <strong>{L("מצב חשיבה ומתמטיקה (לא חובה)", "Math / reasoning preset (optional)")}</strong>
        <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">{L("ללא", "None")}</option>
          {REASONING_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label} · {p.paramsB}B</option>)}
        </select>
      </label>
      {warn && (
        <p className="small" role="alert">
          {L(
            `אזהרה: המודל והזיכרון של החשיבה (KV cache, כ-${warn.kvGb} GB) צריכים כ-${warn.needGb} GB, ובכרטיס יש ${Math.round(warn.vramGb)} GB. חלק יעבור ל-RAM והמודל יאט. מודל קטן יותר ירוץ מהר יותר.`,
            `Warning: this model plus its thinking memory (KV cache, about ${warn.kvGb} GB) needs about ${warn.needGb} GB, and the card has ${Math.round(warn.vramGb)} GB. Part spills into RAM and it gets slow. A smaller model runs faster.`,
          )}
        </p>
      )}
    </section>
  );
}
