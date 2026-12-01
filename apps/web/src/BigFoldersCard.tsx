import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import type { BigFolder, DiskView } from "./health-glance";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const GB = 1024 ** 3;
const size = (b: number) => (b >= 10 * GB ? `${Math.round(b / GB)} GB` : b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`);

/** One folder and, folded, its largest sub-folders (the scan keeps two levels, the 15 largest at each). */
function FolderRow({ f, of }: { f: BigFolder; of: number }) {
  const pct = of > 0 ? Math.min(100, Math.round((f.bytes / of) * 100)) : 0;
  const head = (
    <span className="row small big-folder-head">
      <bdi className="grow" dir="ltr">{f.name}</bdi>
      <bdi className="muted" dir="ltr">{size(f.bytes)}{f.partial ? "+" : ""}</bdi>
    </span>
  );
  const bar = <div className="health-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${f.name}: ${size(f.bytes)}`}><span style={{ width: `${pct}%` }} /></div>;
  if (!f.children?.length) return <li className="big-folder">{head}{bar}</li>;
  return (
    <li className="big-folder">
      <details>
        <summary>{head}</summary>
        {bar}
        <ul className="big-folders">{f.children.map((c) => <FolderRow key={c.name} f={c} of={f.bytes} />)}</ul>
      </details>
    </li>
  );
}

/**
 * "What's big on C" (PC Health): the largest folders in the places that fill the system drive (Temp, AppData,
 * ProgramData, the home folder), two levels deep (the 15 largest at each), folded; what grew fast since the scan before; and "Scan now"
 * (the scan runs on the PC in the background, up to four minutes). Read-only, works on a 390 px phone and over
 * remote (it only calls the PC's API).
 *
 * @param props.initial - The `disk` part of `/api/pc-health`, when the page already has it.
 */
export function BigFoldersCard({ initial }: { initial?: DiskView }) {
  const [view, setView] = useState<DiskView | undefined>(initial);
  const [error, setError] = useState("");
  useEffect(() => {
    setView(initial);
  }, [initial]);
  // While the PC scans, ask again every 5 s.
  useEffect(() => {
    if (!view?.scanning) return;
    const t = setTimeout(() => void api<DiskView>("/api/pc-health/disk").then(setView, () => undefined), 5000);
    return () => clearTimeout(t);
  }, [view]);
  const scan = () => {
    setError("");
    void api<DiskView>("/api/pc-health/disk/scan", { method: "POST" }).then((v) => setView({ ...v, scanning: true }), (e: Error) => setError(e.message));
  };
  const roots = view?.scan?.roots ?? [];
  const most = roots[0]?.bytes ?? 0;
  return (
    <section className="card stack" aria-label={L("מה גדול בכונן", "What's big on the drive")}>
      <div className="row">
        <h2 className="grow">{L("מה גדול בכונן", "What's big on the drive")}</h2>
        <button type="button" disabled={view?.scanning} onClick={scan}>{view?.scanning ? L("סורק…", "Scanning…") : L("סרוק עכשיו", "Scan now")}</button>
      </div>
      <p className="muted small">{L("התיקיות הגדולות ביותר במקומות שממלאים את כונן המערכת בלי שרואים: Temp, ‏AppData, ‏ProgramData ותיקיית הבית. רק קריאה, שום דבר לא נמחק.", "The largest folders in the places that fill the system drive unnoticed: Temp, AppData, ProgramData and the home folder. Read-only; nothing is deleted.")}</p>
      {error && <p className="error small" dir="auto">{error}</p>}
      {view?.scanning && (
        <p className="muted small" role="status" dir="auto">
          {view.progress
            ? L(`הסריקה ברקע (עד 4 דקות): ${view.progress.done + 1} מתוך ${view.progress.total}, עכשיו `, `Scanning in the background (up to 4 min): ${view.progress.done + 1} of ${view.progress.total}, now `)
            : L("הסריקה ברקע (עד 4 דקות)…", "Scanning in the background (up to 4 min)…")}
          {view.progress && <bdi dir="ltr">{view.progress.label}</bdi>}
        </p>
      )}
      {(view?.growing ?? []).length > 0 && (
        <ul className="health-items">
          {view!.growing!.map((g) => (
            <li key={g.path} className="health-item warn">
              <span className="health-dot" aria-label={L("כדאי לבדוק", "Worth a look")} />
              <div className="stack">
                <strong dir="auto">{L("גדל מהר:", "Growing fast:")} <bdi dir="ltr">{g.path}</bdi></strong>
                <span className="muted small" dir="auto">{L(`גדל ב-${size(g.grewBytes)} ב-${g.hours} שעות (עכשיו ${size(g.nowBytes)})`, `Grew ${size(g.grewBytes)} in ${g.hours} h (now ${size(g.nowBytes)})`)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {roots.length ? (
        <>
          <ul className="big-folders">{roots.map((r) => <FolderRow key={r.name} f={r} of={most} />)}</ul>
          <span className="muted small">{L(`נסרק ${new Date(view!.scan!.at).toLocaleString("he-IL")} · "+" = הספירה נעצרה במגבלת הזמן, הגודל לפחות כך · אין שורת "גדל מהר" למקום שלא נספר עד הסוף`, `Scanned ${new Date(view!.scan!.at).toLocaleString()} · "+" = counting stopped at the time limit, so the size is at least that · no "growing fast" line for a place not counted to the end`)}</span>
        </>
      ) : (
        !view?.scanning && <p className="muted small">{L("עוד לא נסרק. \"סרוק עכשיו\" לוקח עד 4 דקות ברקע.", "Not scanned yet. \"Scan now\" takes up to 4 minutes in the background.")}</p>
      )}
    </section>
  );
}
