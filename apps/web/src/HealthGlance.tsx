import { getLocale, he$ } from "./i18n";
import { healthGlance, type GlanceLevel, type HealthSnapshot } from "./health-glance";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
/** The word read out for a level (the colour alone says nothing to a screen reader). */
const levelWord = (l: GlanceLevel) => (l === "bad" ? L("דחוף", "Urgent") : l === "warn" ? L("כדאי לבדוק", "Worth a look") : L("תקין", "Fine"));

/**
 * The PC's health at a glance (health-glance.ts): processor, graphics cards and memory as tiles, every drive, the
 * models loaded and what runs now. Read-only; the one action is the page's safe "Free memory…" (it lists what is safe
 * and asks first). Two tiles a row on a 390 px phone, also over remote; on top of the Health page.
 *
 * @param props.data - The answer of `/api/pc-health`.
 * @param props.onFix - Opens "Free memory…" (left out: no button).
 */
export function HealthGlance({ data, onFix }: { data: HealthSnapshot; onFix?: () => void }) {
  const g = healthGlance(data, getLocale() === "he");
  return (
    <Card as="section" variant="card" className="stack health-glance" aria-label={L("המחשב עכשיו", "The PC now")}>
      <h2>{L("המחשב עכשיו", "The PC now")}</h2>
      <div className="glance-tiles">
        {g.tiles.map((t) => (
          <div key={t.id} className={`glance-tile ${t.level}`}>
            <span className="muted small" dir="auto">{t.label}</span>
            <strong dir="ltr">{t.value}</strong>
            {t.pct !== undefined && <div className={`health-bar${t.level === "ok" ? "" : ` ${t.level}`}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={t.pct} aria-label={`${t.label}: ${levelWord(t.level)}`}><span style={{ width: `${t.pct}%` }} /></div>}
          </div>
        ))}
      </div>
      <ul className="glance-list">
        {g.drives.map((d) => (
          <li key={d.id} className={`glance-drive ${d.level}`}>
            <span className="row small"><strong className="grow" dir="ltr">{d.label}</strong><bdi className="muted">{d.value}</bdi></span>
            <div className={`health-bar${d.level === "ok" ? "" : ` ${d.level}`}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.pct} aria-label={`${d.label}: ${levelWord(d.level)}`}><span style={{ width: `${d.pct}%` }} /></div>
          </li>
        ))}
      </ul>
      {(g.big || g.growing.length > 0) && (
        <div className="stack glance-now">
          {g.big && <span className="small"><strong>{L("הכי גדול:", "Biggest:")}</strong> <bdi dir="ltr">{g.big}</bdi></span>}
          {g.growing.map((x, i) => <span key={i} className="small glance-grow" dir="auto">⚠ {x}</span>)}
        </div>
      )}
      <div className="stack glance-now">
        <span className="small"><strong>{L("מודלים טעונים:", "Models loaded:")}</strong> {g.models.length ? g.models.map((m, i) => <bdi key={i} dir="ltr" className="glance-chip">{m}</bdi>) : <span className="muted">{L("אין", "None")}</span>}</span>
        <span className="small"><strong>{L("רץ עכשיו:", "Running now:")}</strong> {g.running.length ? g.running.map((r, i) => <bdi key={i} dir="auto" className="glance-chip">{r}</bdi>) : <span className="muted">{L("כלום", "Nothing")}</span>}</span>
      </div>
      {onFix && <Button style={{ alignSelf: "start" }} onClick={onFix}>{L("שחרר זיכרון…", "Free memory…")}</Button>}
    </Card>
  );
}
