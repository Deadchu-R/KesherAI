/**
 * Models > Chat: "Big MoE models" catalog (the MoeDownload* boards). Lists the big mixture-of-experts models with their
 * size, licence and a badge for this computer, and a Download button with the size in each row: nothing downloads until
 * that button is pressed (a licence that is not a standard open-source one asks once more first). Data: GET
 * /api/models/moe-catalog, /api/downloads (progress), /api/downloads/plan (room on the drive). The same card shows in
 * the chat (`moe_models_status`), on the phone and in remote; every action is its own API call.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { toast } from "./library";
import { closePanel } from "./ArtifactPanel";
import { StatusCard, StatusPanel } from "./StatusSurfaceShell";
import { loadState } from "./status-surfaces-view";
import { moeCatalogBadge, moeCatalogSize, moeDownloadState, type MoeCatalogView, type MoeJob } from "./moe-tune-text";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

interface Room {
  fitsDisk: boolean;
  freeGb?: number;
  drive: string;
  drives?: Array<{ id: string; dir: string }>;
}

/** The room a model needs: the plan reads only the name's ending and the size. */
const planFor = (r: MoeCatalogView) => api<Room>(`/api/downloads/plan?${new URLSearchParams({ repo: r.repo, path: "model.gguf", category: "chat", size: String(Math.round(r.sizeGb * 1024 ** 3)) })}`);

const gb = (n: number) => `${Math.round(n)} GB`;

/** Reads the catalog; the download jobs again every 3 s while the list shows. */
function useCatalog() {
  const [rows, setRows] = useState<MoeCatalogView[] | null>(null);
  const [error, setError] = useState("");
  const [jobs, setJobs] = useState<MoeJob[]>([]);
  const reload = useCallback(() => {
    void api<MoeCatalogView[]>("/api/models/moe-catalog").then((r) => { setRows(Array.isArray(r) ? r : []); setError(""); }, (e: Error) => setError(e.message || "error"));
  }, []);
  const readJobs = useCallback(() => void api<MoeJob[]>("/api/downloads").then((j) => setJobs(Array.isArray(j) ? j : []), () => undefined), []);
  useEffect(() => {
    reload();
    readJobs();
    const t = setInterval(() => document.visibilityState !== "hidden" && readJobs(), 3000);
    return () => clearInterval(t);
  }, [reload, readJobs]);
  return { rows, error, jobs, reload, readJobs };
}

/** One model: its facts, and Download with the size (or where the download stands). */
function Row({ r, jobs, started }: { r: MoeCatalogView; jobs: MoeJob[]; started: () => void }) {
  const he = getLocale() === "he";
  const badge = moeCatalogBadge(r, he);
  const [room, setRoom] = useState<Room | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = moeDownloadState(r, jobs);
  useEffect(() => {
    void planFor(r).then(setRoom, () => undefined);
  }, [r.repo, r.sizeGb]);
  const noRoom = room?.fitsDisk === false;
  const download = async () => {
    setBusy(true);
    try {
      const re = new RegExp(r.filePattern);
      const files = (await api<Array<{ path: string }>>(`/api/hub/files?${new URLSearchParams({ repo: r.repo })}`)).filter((f) => re.test(f.path));
      if (!files.length) throw new Error(he ? "הקבצים לא נמצאו במאגר." : "The files were not found in the repo.");
      for (const f of files) await api("/api/downloads", { method: "POST", body: { repo: r.repo, path: f.path, category: "chat", ...(room ? { drive: room.drive } : {}) } });
      setAsking(false);
      started();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const card = `https://huggingface.co/${r.repo}`;
  const dir = room?.drives?.find((x) => x.id === room.drive)?.dir;
  return (
    <div className="moe-catalog-row stack" data-testid="moe-catalog-row">
      <div className="row wrap">
        <strong className="grow" dir="auto">{r.name}</strong>
        <span className={`pill ${badge.kind}`} data-testid="moe-catalog-badge">{badge.text}</span>
      </div>
      <div className="row wrap small">
        <span className="mono muted" dir="ltr">{moeCatalogSize(r, he)}</span>
        <span className={`pill ${r.licenseOpen ? "good" : "warn"}`} dir="ltr" title={r.licenseOpen ? (he ? "רישיון קוד פתוח רגיל" : "Standard open-source licence") : (he ? "לא רישיון קוד פתוח רגיל: כדאי לקרוא אותו" : "Not a standard open-source licence: read it first")}>{r.license}</span>
      </div>
      <span className="muted small" dir="auto">{he ? r.note.he : r.note.en}</span>
      <a className="small mono moe-repo" dir="ltr" href={card} target="_blank" rel="noopener noreferrer">{r.repo}</a>
      {d.state === "busy" ? (
        <div className="row wrap">
          <span className="pill warn" data-testid="moe-download-progress">{he ? `יורד ברקע ${d.percent}%` : `Downloading ${d.percent}%`}</span>
          <a className="button small" href="#/downloads" onClick={closePanel}>{he ? "הצג בהורדות" : "Show in downloads"}</a>
        </div>
      ) : d.state === "done" ? (
        <span className="pill good">{he ? "✓ ירד" : "✓ Downloaded"}</span>
      ) : asking ? (
        <Card variant="card" className="stack" role="group" aria-label={he ? "אישור הורדה" : "Confirm download"}>
          <strong>{he ? `להוריד ${gb(r.sizeGb)}?` : `Download ${gb(r.sizeGb)}?`}</strong>
          <span className="muted small" dir="auto">
            {he ? `${r.parts} קבצים` : `${r.parts} file(s)`}
            {dir ? (he ? ` אל ${dir}` : ` to ${dir}`) : ""}
            {room?.freeGb !== undefined ? (he ? ` (פנוי ${gb(room.freeGb)})` : ` (${gb(room.freeGb)} free)`) : ""}
          </span>
          <span className="small" dir="auto">{he ? "הרישיון אינו רישיון קוד פתוח רגיל. כדאי לקרוא אותו קודם." : "This is not a standard open-source licence. Read it first."}</span>
          <div className="row wrap">
            <Button variant="primary" type="button" disabled={busy} onClick={() => void download()}>{busy ? "…" : he ? "הורד" : "Download"}</Button>
            <a className="button" href={card} target="_blank" rel="noopener noreferrer">{he ? "קרא רישיון" : "Read licence"}</a>
            <Button type="button" onClick={() => setAsking(false)}>{he ? "ביטול" : "Cancel"}</Button>
          </div>
        </Card>
      ) : r.tooBig ? null : (
        <>
          <div className="row wrap">
            <Button variant="primary" type="button" data-testid="moe-download" disabled={busy || noRoom} onClick={() => (r.licenseOpen ? void download() : setAsking(true))}>{busy ? "…" : `${he ? "הורד" : "Download"} · ${gb(r.sizeGb)}`}</Button>
          </div>
          {noRoom && <span className="small muted" dir="auto">{he ? "✕ אין מספיק מקום" : "✕ Not enough space"}{room?.freeGb !== undefined ? (he ? `: פנוי ${gb(room.freeGb)}.` : `: ${gb(room.freeGb)} free.`) : "."}</span>}
        </>
      )}
    </div>
  );
}

function Rows({ rows, jobs, started }: { rows: MoeCatalogView[]; jobs: MoeJob[]; started: () => void }) {
  const he = getLocale() === "he";
  return (
    <>
      <p className="muted small" dir="auto">{he ? "מודלים שבדרך כלל לא נכנסים כולם בכרטיס המסך: המומחים נשארים ב-RAM. יורד רק בלחיצה שלך." : "Models that usually do not fit in the graphics card: the experts stay in RAM. Downloads only when you press."}</p>
      <div className="list">{rows.map((r) => <Row key={r.id} r={r} jobs={jobs} started={started} />)}</div>
    </>
  );
}

const title = () => (getLocale() === "he" ? "מודלי MoE גדולים" : "Big MoE models");

/** The catalog card; renders nothing until the list arrives or when the server answers an error or an empty list. */
export function MoeCatalogCard() {
  const { rows, jobs, readJobs } = useCatalog();
  if (!rows?.length) return null;
  return (
    <Card as="section" variant="card" className="stack moe-catalog" data-testid="moe-catalog">
      <h2>{title()}</h2>
      <Rows rows={rows} jobs={jobs} started={readJobs} />
    </Card>
  );
}

/**
 * The chat's card (`moe_models_status`).
 *
 * @param props - `item`.
 */
export function MoeChatCard({ item }: SurfaceCardProps) {
  const { rows, error, jobs, reload, readJobs } = useCatalog();
  const he = getLocale() === "he";
  const states = (rows ?? []).map((r) => moeDownloadState(r, jobs).state);
  const done = states.filter((s) => s === "done").length;
  const word = states.includes("busy")
    ? { stateWord: he ? "יורד" : "Downloading", tone: "warn" as const }
    : { stateWord: done ? (he ? `ירדו: ${done}` : `${done} downloaded`) : he ? "שום מודל לא ירד" : "None downloaded", tone: done ? ("good" as const) : ("muted" as const) };
  return (
    <StatusCard item={item} icon="🧩" title={title()} state={loadState(rows, error, !!rows && !rows.length)} error={error} retry={reload} empty={he ? "אין מודלים ברשימה." : "No models in the list."} {...word}>
      {rows && (
        <div className="stack moe-catalog">
          <Rows rows={rows.filter((r) => !r.tooBig).slice(0, 2)} jobs={jobs} started={readJobs} />
          <a className="button small" href="#/models">{he ? "פתח את עמוד המודלים" : "Open the Models page"}</a>
        </div>
      )}
    </StatusCard>
  );
}

/**
 * The side panel: the whole list.
 *
 * @param props - `full` / `onFull`.
 */
export function MoeChatPanel({ full, onFull }: SurfacePanelProps) {
  const { rows, jobs, readJobs } = useCatalog();
  return (
    <StatusPanel icon="🧩" title={title()} full={full} onFull={onFull} className="moe-panel">
      <div className="moe-catalog stack">{rows && <Rows rows={rows} jobs={jobs} started={readJobs} />}</div>
    </StatusPanel>
  );
}
