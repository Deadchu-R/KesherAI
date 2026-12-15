/**
 * Models > Chat: "Big MoE models" catalog. Lists the big mixture-of-experts models (docs/WORK_LIST.md #58 M6) with
 * their size, licence and a badge for this computer: "Needs offload" (the file is bigger than the video memory, so
 * the experts stay in RAM; "Tune for this PC" then plans the split), "Fits in video memory" or "Too big for this PC".
 * Information only: nothing downloads or loads from here. Data: GET /api/models/moe-catalog (marked by the server for
 * this computer, so it is the same from the phone in remote). Long names and notes wrap inside the card at 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { moeCatalogBadge, moeCatalogSize, type MoeCatalogView } from "./moe-tune-text";

/** The catalog card; renders nothing until the list arrives or when the server answers an error or an empty list. */
export function MoeCatalogCard() {
  const [rows, setRows] = useState<MoeCatalogView[] | null>(null);
  useEffect(() => {
    void api<MoeCatalogView[]>("/api/models/moe-catalog").then((r) => setRows(Array.isArray(r) ? r : []), () => setRows([]));
  }, []);
  if (!rows?.length) return null;
  const he = getLocale() === "he";
  return (
    <section className="card stack moe-catalog" data-testid="moe-catalog">
      <h2>{he ? "מודלי MoE גדולים" : "Big MoE models"}</h2>
      <p className="muted small" dir="auto">{he ? "מודלים שבדרך כלל לא נכנסים כולם בכרטיס המסך: המומחים נשארים ב-RAM. לידיעה בלבד, שום דבר לא יורד מכאן." : "Models that usually do not fit in the graphics card: the experts stay in RAM. Information only; nothing downloads from here."}</p>
      <div className="list">
        {rows.map((r) => {
          const badge = moeCatalogBadge(r, he);
          return (
            <div key={r.id} className="moe-catalog-row stack" data-testid="moe-catalog-row">
              <div className="row wrap">
                <strong className="grow" dir="auto">{r.name}</strong>
                <span className={`pill ${badge.kind}`} data-testid="moe-catalog-badge">{badge.text}</span>
              </div>
              <div className="row wrap small">
                <span className="mono muted" dir="ltr">{moeCatalogSize(r, he)}</span>
                <span className={`pill ${r.licenseOpen ? "good" : "warn"}`} dir="ltr" title={r.licenseOpen ? (he ? "רישיון קוד פתוח רגיל" : "Standard open-source licence") : (he ? "לא רישיון קוד פתוח רגיל: כדאי לקרוא אותו" : "Not a standard open-source licence: read it first")}>{r.license}</span>
              </div>
              <span className="muted small" dir="auto">{he ? r.note.he : r.note.en}</span>
              <a className="small mono moe-repo" dir="ltr" href={`https://huggingface.co/${r.repo}`} target="_blank" rel="noopener noreferrer">{r.repo}</a>
            </div>
          );
        })}
      </div>
    </section>
  );
}
