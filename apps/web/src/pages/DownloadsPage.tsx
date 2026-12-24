import "../downloads-page.css";
import { useCallback, useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { EmptyState } from "../ui/StateViews";
import { StatusRow } from "../ui/Rows";
import { DontSlowToggle, ErrorCard, JobMeters, PhaseTrack, VerifyActions, eta, gb, mbps, refreshDownloads, useDownloads, type Job } from "../Downloads";
import { getLocale, t, he$, type StringKey } from "../i18n";
import { Select } from "../ui/Select";
import { Segmented } from "../ui/Segmented";
import { categoryStyle } from "../category-hue";
import { DOWNLOAD_STATES, countDownloadStates, filterDownloadGroups, type DownloadFilter, type DownloadState } from "../download-filter";
import { startPolling } from "../poll";
import { ShowMoreRows } from "../ShowMoreRows";
import { useRowWindow } from "../list-window";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The filter's labels (he, en). */
const STATE_NAME: Record<DownloadState, [string, string]> = { running: ["רצות", "Running"], waiting: ["בתור", "Waiting"], finished: ["הסתיימו", "Finished"], failed: ["נכשלו", "Failed"] };

/** How many finished downloads the page lists. */
export const FINISHED_SHOWN = 30;

/** A place downloads are saved to, with its free space (from `/api/downloads/drives`; ids and sizes only). */
interface Drive { id: "models" | "heavy"; freeGb?: number; totalGb?: number }

/** The four lists of the page, from every download the server knows. */
export interface DownloadGroups {
  /** Downloading or being checked. */
  running: Job[];
  /** Waiting, in the order they start (place 1 first). */
  queued: Job[];
  /** Paused by the user: they keep their file and wait for Resume. */
  paused: Job[];
  /** Done, newest first, at most {@link FINISHED_SHOWN}. */
  finished: Job[];
  /** Failed or stopped, newest first. */
  failed: Job[];
}

/**
 * Splits the downloads (newest first, as {@link useDownloads} gives them) into the page's lists. The queue follows the
 * server's places, never the order they were first seen in.
 *
 * @param all - Every download.
 * @returns The lists.
 */
export function groupDownloads(all: Job[]): DownloadGroups {
  const by = (...s: string[]) => all.filter((j) => s.includes(j.status));
  return {
    running: by("downloading", "verifying").reverse(),
    queued: by("queued").sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9)),
    paused: by("paused").reverse(),
    finished: by("done").slice(0, FINISHED_SHOWN),
    failed: by("failed", "cancelled"),
  };
}

/**
 * The full Downloads page (`#/downloads`): what runs, the queue (drag or use the arrows to reorder it; the buttons
 * are 44 px tall for a thumb), what finished and what failed, the free space of each drive and the total speed. It
 * only sends job ids and places to the server, so it works from the phone exactly as on the computer.
 */
export function DownloadsPage() {
  const all = useDownloads();
  const [drives, setDrives] = useState<Drive[]>([]);
  const [max, setMax] = useState(2);
  const [parts, setParts] = useState(4);
  const [busy, setBusy] = useState({ on: true, share: 0.5 });
  const [verifyBig, setVerifyBig] = useState(true);
  const [problem, setProblem] = useState("");
  const [dragId, setDragId] = useState<string | undefined>();
  const light = document.documentElement.dataset.light === "1";
  const [state, setState] = useState<DownloadFilter>("all");
  const groups = groupDownloads(all);
  const counts = countDownloadStates(groups);
  // The summary and the pause buttons always count every download; only the lists below follow the filter.
  const speed = groups.running.reduce((n, j) => n + (j.status === "downloading" ? j.speed : 0), 0);
  const left = [...groups.running, ...groups.queued].reduce((n, j) => n + Math.max(0, (j.total ?? 0) - j.received), 0);

  const loadDrives = useCallback(() => void api<Drive[]>("/api/downloads/drives").then(setDrives).catch(() => undefined), []);
  useEffect(() => {
    loadDrives();
    void api<{ max: number }>("/api/downloads/concurrency").then((r) => setMax(r.max)).catch(() => undefined);
    void api<{ parts: number }>("/api/downloads/parts").then((r) => setParts(r.parts)).catch(() => undefined);
    void api<{ on: boolean; share: number }>("/api/downloads/busy").then(setBusy).catch(() => undefined);
    void api<{ on: boolean }>("/api/downloads/verify-auto").then((r) => setVerifyBig(r.on)).catch(() => undefined);
    // Free space changes as files land: look again every half minute.
    const timer = startPolling(loadDrives, 30_000, { whenHidden: "pause", skipFirst: true });
    return timer;
  }, [loadDrives]);
  useEffect(() => void refreshDownloads(), []);

  /** One call to the server, then the list again (a phone behind a proxy may get no live events). */
  const act = async (path: string, body?: unknown, method = "POST") => {
    setProblem("");
    try {
      await api(`/api/downloads/${path}`, { method, ...(body !== undefined ? { body } : {}) });
    } catch (e) {
      setProblem((e as Error).message);
    }
    await refreshDownloads();
    loadDrives();
  };
  const changeMax = (n: number) => {
    setMax(n);
    void act("concurrency", { max: n }, "PUT");
  };

  const changeParts = (n: number) => {
    setParts(n);
    void act("parts", { parts: n }, "PUT");
  };

  const changeBusy = (patch: Partial<typeof busy>) => {
    setBusy({ ...busy, ...patch });
    void act("busy", patch, "PUT");
  };
  const changeVerifyBig = (on: boolean) => {
    setVerifyBig(on);
    void act("verify-auto", { on }, "PUT");
  };

  const driveName = (id: Drive["id"]) => (id === "heavy" ? L("כונן הנתונים הכבדים", "Heavy-data drive") : L("תיקיית ההורדות", "Download folder"));
  const { running, queued, paused, finished, failed } = filterDownloadGroups(groups, state);
  const downloadWindow = useRowWindow([...finished, ...failed, ...running], {
    step: 20,
    resetKey: state,
    keep: (j) => j.status === "downloading" || j.status === "verifying",
  });
  const visible = new Set(downloadWindow.rows);
  const visibleFailed = failed.filter((j) => visible.has(j));
  const hasPause = groups.running.length + groups.queued.length > 0;

  return (
    <div className="page dl-page">
      <div className="row dl-page-head">
        <h1 className="grow">{t("downloads")}</h1>
        {hasPause && <button type="button" onClick={() => void act("pause-all")}>{L("השהה הכול", "Pause all")}</button>}
        {groups.paused.length > 0 && <button type="button" className="primary" onClick={() => void act("resume-all")}>{L("המשך הכול", "Resume all")}</button>}
      </div>

      <section className="card dl-summary" aria-label={L("סיכום", "Summary")}>
        <div className="dl-stats">
          <div><span className="muted small">{L("מהירות כוללת", "Total speed")}</span><strong className="mono" dir="ltr">{speed > 0 ? mbps(speed) : "—"}</strong></div>
          <div><span className="muted small">{L("פעילות", "Active")}</span><strong>{groups.running.length} / {max}</strong></div>
          <div><span className="muted small">{L("בתור", "Waiting")}</span><strong>{groups.queued.length}</strong></div>
          {speed > 0 && left > 0 && <div><span className="muted small">{L("זמן שנשאר לכולן", "Time left for all")}</span><strong>{eta(left / speed)}</strong></div>}
        </div>
        {drives.length > 0 && (
          <ul className="dl-drives">
            {drives.map((d) => {
              const used = d.totalGb && d.freeGb !== undefined ? Math.round(100 * (1 - d.freeGb / d.totalGb)) : undefined;
              return (
                <li key={d.id}>
                  <div className="row small"><span className="grow">{driveName(d.id)}</span>{d.freeGb !== undefined && <span className="mono" dir="ltr">{L("פנוי", "Free")} {Math.round(d.freeGb)} GB{d.totalGb ? ` / ${Math.round(d.totalGb)} GB` : ""}</span>}</div>
                  {used !== undefined && <div className="bar" role="progressbar" aria-label={driveName(d.id)} aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${used}%` }} /></div>}
                </li>
              );
            })}
          </ul>
        )}
        <label className="row small">
          <span className="grow">{L("כמה הורדות במקביל", "Downloads at the same time")}</span>
          <Select value={max} onChange={(e) => changeMax(Number(e.target.value))}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</Select>
        </label>
        <label className="row small">
          <span className="grow">{L("חלקים בכל הורדה (קבצים מ-1 GB)", "Parts per download (files from 1 GB)")}</span>
          <Select value={parts} onChange={(e) => changeParts(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n === 1 ? L("1 (כבוי)", "1 (off)") : n}</option>)}</Select>
        </label>
        <label className="check small">
          <input type="checkbox" checked={busy.on} onChange={(e) => changeBusy({ on: e.target.checked })} /> {L("האט הורדות כשהמחשב עסוק", "Slow downloads while the PC is busy")}
        </label>
        {busy.on && (
          <>
            <label className="row small">
              <span className="grow">{L("כשהצ'אט עונה, ההורדות רצות במהירות של", "While the chat answers, downloads keep")}</span>
              <Select value={String(Math.round(busy.share * 100))} onChange={(e) => changeBusy({ share: Number(e.target.value) / 100 })}>
                {[...new Set([25, 50, 75, Math.round(busy.share * 100)])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}%</option>)}
              </Select>
            </label>
            <span className="muted small">{L("כשמשחק ב-Unity או ב-Unreal רץ (Play) ההורדות נעצרות וממשיכות אחרי. הורדה שסימנתם \"אל תאט\" לא נעצרת.", "While a Unity or Unreal game is in Play, downloads pause and go on after it. A download marked \"Don't slow\" never does.")}</span>
          </>
        )}
        <label className="check small">
          <input type="checkbox" checked={verifyBig} onChange={(e) => changeVerifyBig(e.target.checked)} /> {L("בדוק קבצים מעל 1 GB מול ה-hash באתר אחרי ההורדה", "Check files over 1 GB against the hub's hash after the download")}
        </label>
        {problem && <span className="error small">{problem}</span>}
      </section>

      {all.length > 1 && (
        <Segmented aria-label={L("סינון הורדות", "Filter downloads")} value={state} onChange={setState} options={[
          { id: "all", label: L("הכול", "All") },
          ...DOWNLOAD_STATES.filter((k) => counts[k] > 0 || state === k).map((k) => ({ id: k, label: `${L(...STATE_NAME[k])} ${counts[k]}` })),
        ]} />
      )}
      {all.length === 0 && <section className="card"><EmptyState icon="download" text={L("אין הורדות כרגע. הורדה שתתחיל תופיע כאן.", "No downloads yet. One you start shows up here.")} /></section>}

      {running.length > 0 && (
        <section className="stack dl-group cat-coded" style={categoryStyle("running", light)} aria-label={L("רצות עכשיו", "Running")}>
          <h2>{L("רצות עכשיו", "Running")} <span className="muted small">{running.length}</span></h2>
          {running.filter((j) => visible.has(j)).map((j) => (
            <article key={j.id} className="card dl-item">
              <StatusRow icon="download" name={<span className="mono" dir="ltr" title={j.label}>{j.label}</span>} state={t(`dl-${j.status}` as StringKey)} tone="good" />
              <PhaseTrack status={j.status} />
              <JobMeters j={j} />
              {j.status === "downloading" && <DontSlowToggle j={j} onDone={() => void refreshDownloads()} />}
              <div className="row dl-actions">
                <button type="button" onClick={() => void act(`${j.id}/pause`)}>{t("dlPause")}</button>
                <button type="button" onClick={() => void act(j.id, undefined, "DELETE")}>{t("cancel")}</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {(queued.length > 0 || paused.length > 0) && (
        <section className="stack dl-group cat-coded" style={categoryStyle("waiting", light)} aria-label={L("בתור", "Queued")}>
          <h2>{L("בתור", "Queued")} <span className="muted small">{queued.length + paused.length}</span></h2>
          {queued.length > 1 && <p className="muted small">{L("גררו כדי לשנות סדר, או השתמשו בחיצים. ההורדה הראשונה מתחילה ראשונה.", "Drag to change the order, or use the arrows. The first one starts first.")}</p>}
          <ol className="dl-queue">
            {queued.map((j, i) => (
              <li
                key={j.id}
                className={`card dl-item${dragId === j.id ? " dragging" : ""}`}
                draggable
                onDragStart={() => setDragId(j.id)}
                onDragEnd={() => setDragId(undefined)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragId && dragId !== j.id) void act(`${dragId}/move`, { to: i });
                  setDragId(undefined);
                }}
              >
                <div className="row">
                  <span className="dl-handle" aria-hidden="true" title={L("גרור", "Drag")}>⠿</span>
                  <span className="dl-place mono" dir="ltr">{i + 1}</span>
                  <Name j={j} />
                </div>
                <JobMeters j={j} />
                <DontSlowToggle j={j} onDone={() => void refreshDownloads()} />
                <div className="row dl-actions">
                  <button type="button" disabled={i === 0} onClick={() => void act(`${j.id}/move`, { to: "up" })} aria-label={L("הזז למעלה", "Move up")}>↑</button>
                  <button type="button" disabled={i === queued.length - 1} onClick={() => void act(`${j.id}/move`, { to: "down" })} aria-label={L("הזז למטה", "Move down")}>↓</button>
                  {i > 0 && <button type="button" onClick={() => void act(`${j.id}/move`, { to: "top" })}>{L("העבר לראש", "Move to top")}</button>}
                  <button type="button" onClick={() => void act(`${j.id}/pause`)}>{t("dlPause")}</button>
                  <button type="button" onClick={() => void act(j.id, undefined, "DELETE")}>{t("cancel")}</button>
                </div>
              </li>
            ))}
          </ol>
          {paused.map((j) => (
            <article key={j.id} className="card dl-item">
              <Name j={j} />
              <JobMeters j={j} />
              <div className="row dl-actions">
                <button type="button" className="primary" onClick={() => void act(`${j.id}/retry`)}>{t("dlResume")}</button>
                <button type="button" onClick={() => void act(j.id, undefined, "DELETE")}>{t("cancel")}</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {finished.length > 0 && (
        <section className="stack dl-group cat-coded" style={categoryStyle("finished", light)} aria-label={L("הסתיימו", "Finished")}>
          <h2>{L("הסתיימו", "Finished")} <span className="muted small">{finished.length}</span></h2>
          {finished.filter((j) => visible.has(j)).map((j) => (
            <article key={j.id} className="card dl-item">
              <Name j={j} />
              <VerifyActions j={j} onDone={() => void refreshDownloads()} />
              <div className="row dl-actions">
                {j.total ? <span className="muted small mono grow" dir="ltr">{gb(j.total)}</span> : <span className="grow" />}
                {/* The folder opens on the computer itself, so it is not offered on a phone (the server refuses it there too). */}
                {!isRemote() && <button type="button" onClick={() => void act(`${j.id}/open-folder`)}>{L("פתח תיקייה", "Open folder")}</button>}
                <button type="button" onClick={() => void act(j.id, undefined, "DELETE")} aria-label={t("remove")}>✕</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {visibleFailed.length > 0 && (
        <section className="stack dl-group cat-coded" style={categoryStyle("failed", light)} aria-label={L("נכשלו", "Failed")}>
          <h2>{L("נכשלו", "Failed")} <span className="muted small">{failed.length}</span></h2>
          {visibleFailed.map((j) => (
            <article key={j.id} className="card dl-item">
              {j.status === "failed" ? (
                <>
                  <StatusRow icon="download" name={<span className="mono" dir="ltr" title={j.label}>{j.label}</span>} state={t(`dl-${j.status}` as StringKey)} tone="bad" />
                  <ErrorCard j={j} />
                </>
              ) : <StatusRow name={<span className="mono" dir="ltr" title={j.label}>{j.label}</span>} state={t(`dl-${j.status}` as StringKey)} tone="warn" detail={L("נעצרה. מה שירד נשמר.", "Stopped. What was downloaded is kept.")} />}
              <div className="row dl-actions">
                {j.status === "cancelled" && <button type="button" className="primary" onClick={() => void act(`${j.id}/retry`)}>{t("retry")}</button>}
                <button type="button" onClick={() => void act(j.id, undefined, "DELETE")} aria-label={t("remove")}>✕</button>
              </div>
            </article>
          ))}
        </section>
      )}
      <ShowMoreRows hidden={downloadWindow.hidden} onMore={downloadWindow.more} />
    </div>
  );
}

/** A download's name and status pill. */
function Name({ j }: { j: Job }) {
  return (
    <div className="row dl-name-row">
      <span className="mono grow dl-name" dir="ltr" title={j.label}>{j.label}</span>
      <span className={`pill ${j.status === "done" ? "good" : j.status === "failed" ? "bad" : ""}`}>{t(`dl-${j.status}` as StringKey)}</span>
    </div>
  );
}

