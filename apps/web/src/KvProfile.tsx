import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { ctxLabel, kvGb, suggestLine, type KvProfileView, type KvTypeName } from "./kv-profile-text";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const TYPES: Array<[KvTypeName, string, string]> = [["f16", "16 ביט", "16-bit"], ["q8_0", "8 ביט", "8-bit"], ["q4_0", "4 ביט", "4-bit"]];

/**
 * The context memory (KV cache) of one model at each context size, for 16, 8 and 4 bit, from its header: which
 * sizes stay on the graphics card, and a one-tap "Use" for the suggestion. Nothing loads.
 *
 * @param props.path - The GGUF file.
 * @param props.ctx - The context typed in the form (the suggestion aims at it; default 32k).
 * @param props.onUse - Puts a context and a cache type into the form (saved with the form's own buttons).
 */
export function KvProfile({ path, ctx, onUse }: { path: string; ctx: string; onUse: (ctx: number, kv: KvTypeName) => void }) {
  const [p, setP] = useState<KvProfileView | null | undefined>(undefined);
  const want = Number(ctx) > 0 ? Number(ctx) : 32768;
  useEffect(() => {
    void api<KvProfileView>(`/api/models/kv-profile?path=${encodeURIComponent(path)}&want=${want}`).then(setP, () => setP(null));
  }, [path, want]);
  if (p === null) return null;
  return (
    <details className="kv-profile">
      <summary className="small">{L("זיכרון ההקשר לפי גודל", "Context memory by size")}</summary>
      {!p ? <p className="muted small">{L("טוען…", "Loading…")}</p> : (
        <div className="stack">
          <div className="kv-profile-scroll">
            <table className="kv-profile-table small" dir="ltr">
              <thead>
                <tr>
                  <th>{L("הקשר", "Context")}</th>
                  {TYPES.map(([t, he, en]) => <th key={t} className={p.current === t ? "kv-current" : undefined}>{L(he, en)}</th>)}
                </tr>
              </thead>
              <tbody>
                {p.rows.map((r) => (
                  <tr key={r.context}>
                    <td>{ctxLabel(r.context)}</td>
                    {TYPES.map(([t]) => (
                      <td key={t} className={r.fitsGpu[t] ? "kv-fit" : "kv-spill"} title={r.fitsGpu[t] ? L("נכנס לכרטיס המסך", "Fits on the graphics card") : L("יוצא מכרטיס המסך (איטי יותר)", "Spills off the graphics card (slower)")}>
                        {kvGb(r.kv[t])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">{L(suggestLine(p).he, suggestLine(p).en)}</p>
          {p.suggest.context > 0 && (
            <button type="button" className="btn-ghost small" onClick={() => onUse(p.suggest.context, p.suggest.type)}>
              {L(`להשתמש: ${ctxLabel(p.suggest.context)}, ${TYPES.find((x) => x[0] === p.suggest.type)![1]}`, `Use: ${ctxLabel(p.suggest.context)}, ${TYPES.find((x) => x[0] === p.suggest.type)![2]}`)}
            </button>
          )}
        </div>
      )}
    </details>
  );
}
