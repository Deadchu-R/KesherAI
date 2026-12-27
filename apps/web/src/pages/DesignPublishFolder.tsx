/**
 * "Publish to folder" for designs (Task inbox › Designs and the research designs page, which is also the chat card):
 * the PC writes each approved design to `<publish folder>/<id>/` (board.html, its screenshots, meta.json) so Claude can
 * read finished designs from a folder it already has. Every action is this page's own API call (routes/design-proposals.ts
 * `publish-folder*`), so it works from the phone through remote and inside the chat the same way.
 */
import { useCallback, useEffect, useState } from "react";
import type { DesignFolderRecord } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";
import { closePanel } from "../ArtifactPanel";
import type { SurfacePanelProps } from "../surfaces";
import type { Proposal } from "./GeminiDesigns";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";
import { Switch } from "../ui/Switch";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);
const when = (iso: string) => new Date(iso).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" });

/** A board the Gemini design intake saved (design-publish.ts `IncomingView`). */
interface IncomingItem {
  id: string;
  file: string;
  title: string;
  partial: boolean;
  savedAt: string;
  folder?: DesignFolderRecord;
}

/** What the PC found about the publish folder (design-publish.ts `PublishDirCheck`). */
interface DirCheck {
  exists: boolean;
  writable: boolean;
  reason: string;
  looksLikeDrive: boolean;
}

/** The last batch, kept on the PC (design-proposals.ts `BatchSummary`). */
export interface BatchSummary {
  batchId: string;
  at: string;
  dir: string;
  written: number;
  failed: Array<{ id: string; error: string }>;
}

/** A batch's copy in Google Drive as the PC keeps it (design-drive-ledger.ts `DriveView`): what is up, what is left, the links. */
export interface DriveCopyView {
  uploaded: number;
  total: number;
  pending: Array<{ file: string; error?: string }>;
  link?: string;
  designs: Array<{ folder: string; link: string; board?: string }>;
}

/** The answer of "Publish all to folder" (`POST .../publish-folder/all`). */
interface BatchResult extends BatchSummary {
  indexPath: string;
  drive?: { uploaded: number; failed: Array<{ file: string; error: string }>; link?: string };
  done: Array<{ id: string; folder: string; path: string; files: string[] }>;
}

/** The folder setting, its check, the waiting count, the last batch and the intake list (`GET /api/design-proposals/publish-folder`). */
interface FolderInfo {
  dir: string;
  isDefault: boolean;
  check: DirCheck;
  approved: number;
  lastBatch?: BatchSummary;
  /** The optional copy to the user's Google Drive: whether the Google sign-in exists and whether the switch is on. */
  drive: { available: boolean; on: boolean };
  /** The last batch's copy in Drive, when one was tried. */
  lastDrive?: DriveCopyView;
  incoming: IncomingItem[];
}

const INFO_URL = "/api/design-proposals/publish-folder";

/** Loads the folder info (and again on `load()`); null while loading or when the PC cannot answer. */
function useFolderInfo(): { info: FolderInfo | null; load: () => void } {
  const [info, setInfo] = useState<FolderInfo | null>(null);
  const load = useCallback(() => void api<FolderInfo>(INFO_URL).then(setInfo, () => setInfo(null)), []);
  useEffect(() => { load(); }, [load]);
  return { info, load };
}

/** One short line about the folder's check: writable, or why not. */
function CheckLine({ check }: { check: DirCheck }) {
  return (
    <span className={`small dpub-linetext ${check.writable ? "muted" : "dpub-bad"}`} dir="auto" role={check.writable ? undefined : "alert"}>
      {check.writable ? `✓ ${L("התיקייה זמינה לכתיבה", "The folder can be written to")}${check.exists ? "" : ` (${L("תיווצר בפרסום הראשון", "it is made on the first publish")})`}` : `⚠ ${L("אי אפשר לכתוב לתיקייה", "Cannot write to the folder")}: ${check.reason}`}
      {check.looksLikeDrive ? ` · ☁ ${L("נראית כתיקיית Google Drive", "looks like a Google Drive folder")}` : ""}
    </span>
  );
}

/**
 * The result of a batch: how many were written, how many failed and why, and the folder path (with a copy button) so the
 * user sees where everything went. Read only.
 *
 * @param r - The batch (just run, or the last one kept on the PC; `done` is only on a fresh one).
 */
function BatchLine({ r, driveShown = false }: { r: BatchSummary & Pick<BatchResult, "drive">; driveShown?: boolean }) {
  return (
    <div className="stack dpub-result" role="status" aria-live="polite">
      <span className={`dpub-linetext ${r.failed.length ? "dpub-bad" : ""}`} dir="auto">
        {r.failed.length ? "⚠" : "✓"} {L(`נכתבו ${r.written}, נכשלו ${r.failed.length}`, `${r.written} written, ${r.failed.length} failed`)} · <bdi dir="ltr">{r.batchId}</bdi> · {when(r.at)}
      </span>
      {r.failed.slice(0, 5).map((f) => <span key={f.id} className="small dpub-bad dpub-linetext" dir="auto"><bdi dir="ltr">{f.id}</bdi>: {f.error}</span>)}
      {r.failed.length > 5 && <span className="small muted">{L(`ועוד ${r.failed.length - 5}`, `and ${r.failed.length - 5} more`)}</span>}
      {r.drive && !driveShown && (
        <span className={`small dpub-linetext ${r.drive.failed.length ? "dpub-bad" : "muted"}`} dir="auto">
          ☁ {L(`Google Drive: הועלו ${r.drive.uploaded} קבצים`, `Google Drive: ${r.drive.uploaded} files uploaded`)}{r.drive.failed.length ? `, ${L("נכשלו", "failed")} ${r.drive.failed.length}: ${r.drive.failed[0]!.error}` : ""}
          {r.drive.link && <> · <a href={r.drive.link} target="_blank" rel="noreferrer">{L("פתח ב-Drive", "Open in Drive")}</a></>}
        </span>
      )}
      <span className="row wrap small muted dpub-line">
        <span className="dpub-linetext" dir="auto">📁 {L("התיקייה", "Folder")}:</span>
        <PathText path={r.dir} />
        <IconButton type="button" className="dpub-copy" aria-label={L("העתק נתיב", "Copy path")} onClick={() => copyPath(r.dir)}>⧉</IconButton>
      </span>
    </div>
  );
}

/**
 * The last batch's copy in Google Drive: how many files are up, a link to the batch folder, a link per design (its
 * folder and its board page), and, when some files are not up yet, the reason and one button that sends only those.
 * The button is this page's own API call (no chat message, no model turn), so it works from the phone and in the chat.
 *
 * @param view - What the PC kept of the Drive copy.
 * @param reload - Reloads the folder info after a retry.
 */
export function DriveCopy({ view, reload }: { view: DriveCopyView; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const retry = () => {
    setBusy(true);
    void api<{ run: { uploaded: number; failed: unknown[] } }>(`${INFO_URL}/drive/retry`, { method: "POST", body: {} })
      .then((r) => toast(L(`הועלו ${r.run.uploaded} קבצים`, `${r.run.uploaded} files uploaded`)), (e) => toast((e as Error).message))
      .finally(() => { setBusy(false); reload(); });
  };
  const left = view.pending.length;
  return (
    <div className="stack dpub-drivecopy" role="status" aria-live="polite">
      <span className={`small dpub-linetext ${left ? "dpub-bad" : "muted"}`} dir="auto">
        ☁ {L(`Google Drive: ${view.uploaded} מתוך ${view.total} קבצים`, `Google Drive: ${view.uploaded} of ${view.total} files`)}
        {view.link && <> · <a href={view.link} target="_blank" rel="noreferrer">{L("פתח ב-Drive", "Open in Drive")}</a></>}
      </span>
      {view.designs.slice(0, 6).map((d) => (
        <span key={d.folder} className="row wrap small dpub-linetext dpub-design">
          <bdi dir="ltr" className="dpub-linetext">{d.folder}</bdi>
          <a href={d.link} target="_blank" rel="noreferrer">{L("תיקייה", "Folder")}</a>
          {d.board && <a href={d.board} target="_blank" rel="noreferrer">{L("הלוח", "Board")}</a>}
        </span>
      ))}
      {view.designs.length > 6 && <span className="small muted">{L(`ועוד ${view.designs.length - 6}`, `and ${view.designs.length - 6} more`)}</span>}
      {view.pending.slice(0, 3).map((f) => <span key={f.file} className="small dpub-bad dpub-linetext" dir="auto"><bdi dir="ltr">{f.file}</bdi>{f.error ? `: ${f.error}` : ""}</span>)}
      {left > 3 && <span className="small muted">{L(`ועוד ${left - 3} שלא עלו`, `and ${left - 3} more not up`)}</span>}
      {left > 0 && <Button type="button" disabled={busy} onClick={retry}>☁ {busy ? L("מעלה…", "Uploading…") : L(`שלח את ${left} הקבצים שנשארו`, `Send the ${left} files left`)}</Button>}
    </div>
  );
}

/**
 * "Publish all to folder": one tap writes every approved design that waits, a folder per design
 * (`<screen>-<task id>[-variant-<n>]`: board, meta.json and the screenshot when there is one) and a top-level index.json
 * with a batch id. Then shows the result line (written, failed and why) and the folder path. It is this page's own API
 * call, so it works from the phone through remote and in the chat the same way.
 *
 * @param approved - How many approved designs wait (the count on the button).
 * @param reload - Reloads the proposals after the batch.
 */
export function PublishAllBox({ approved, reload }: { approved: number; reload: () => void }) {
  const { info, load } = useFolderInfo();
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<BatchSummary | null>(null);
  const [err, setErr] = useState("");
  const go = () => {
    setBusy(true);
    setErr("");
    void api<BatchResult>(`${INFO_URL}/all`, { method: "POST", body: {} })
      .then((r) => { setFresh(r); reload(); load(); }, (e) => setErr((e as Error).message))
      .finally(() => setBusy(false));
  };
  const last = fresh ?? info?.lastBatch ?? null;
  return (
    <div className="stack dpub-all" dir="auto">
      <div className="row wrap">
        <Button variant="primary" type="button" disabled={busy || !approved} onClick={go}>📁 {busy ? L("כותב…", "Writing…") : L(`פרסם הכל לתיקייה (${approved})`, `Publish all to folder (${approved})`)}</Button>
        {info && !info.check.writable && <CheckLine check={info.check} />}
      </div>
      {err && <span className="small dpub-bad dpub-linetext" role="alert" dir="auto">⚠ {err}</span>}
      {last && <BatchLine r={last} driveShown={!!info?.lastDrive} />}
      {info?.lastDrive && <DriveCopy view={info.lastDrive} reload={load} />}
    </div>
  );
}

/** Copies a path and says so. */
function copyPath(path: string): void {
  void clipboardWrite(path).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")));
}

/** A path in its own box: left to right, wraps anywhere, never wider than its container. */
function PathText({ path }: { path: string }) {
  return <code className="dpub-path" dir="ltr">{path}</code>;
}

/**
 * The line under a design written to the publish folder: "published to folder", when, and the path with a copy button.
 *
 * @param p - The proposal (nothing is shown unless it has a `folder`).
 */
export function FolderLine({ p }: { p: Proposal }) {
  if (!p.folder) return null;
  return (
    <span className="row wrap small muted dpub-line">
      <span className="grow dpub-linetext" dir="auto">📁 {L("פורסם לתיקייה", "Published to folder")} {when(p.folder.at)}</span>
      <PathText path={p.folder.path} />
      <IconButton type="button" className="dpub-copy" aria-label={L("העתק נתיב", "Copy path")} onClick={() => copyPath(p.folder!.path)}>⧉</IconButton>
    </span>
  );
}

/**
 * The per-design button: writes this approved design to the publish folder (again, when it is already there).
 *
 * @param p - The proposal (approved or already in the folder; otherwise nothing is shown).
 * @param reload - Reloads the list after the write.
 */
export function PublishFolderButton({ p, reload }: { p: Proposal; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  if (p.state !== "accepted" && p.state !== "folder") return null;
  const go = () => {
    setBusy(true);
    void api<Proposal>(`/api/design-proposals/${encodeURIComponent(p.id)}/publish-folder`, { method: "POST", body: {} })
      .then((r) => { toast(L("נכתב לתיקייה", "Written to the folder") + (r.folder ? `: ${r.folder.path}` : "")); reload(); }, (e) => toast((e as Error).message))
      .finally(() => setBusy(false));
  };
  return <Button type="button" disabled={busy} onClick={go}>📁 {p.state === "folder" ? L("כתוב שוב לתיקייה", "Write to folder again") : L("פרסם לתיקייה", "Publish to folder")}</Button>;
}

/**
 * The publish folder's panel: the path with a copy button and a field to pick another folder, "Publish all approved",
 * and the "From Gemini" list (boards the Gemini design intake saved) with the same button.
 *
 * @param approved - How many approved designs wait (the count on "Publish all to folder").
 * @param reload - Reloads the proposals after a write.
 * @param withBatch - Show the batch button here (false where {@link PublishAllBox} already sits, the Designs tab's "Waiting to publish").
 */
export function PublishFolderPanel({ approved, reload, withBatch = true }: { approved: number; reload: () => void; withBatch?: boolean }) {
  const { info, load } = useFolderInfo();
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const run = (job: () => Promise<void>) => {
    setBusy(true);
    void job().catch((e) => toast((e as Error).message)).finally(() => setBusy(false));
  };
  const save = (dir: string) => run(async () => {
    await api("/api/design-proposals/publish-folder", { method: "PUT", body: { dir } });
    setEdit(false);
    load();
  });
  const one = (file: string) => run(async () => {
    const r = await api<{ path: string }>("/api/design-proposals/publish-folder/incoming", { method: "POST", body: { file } });
    toast(`${L("נכתב לתיקייה", "Written to the folder")}: ${r.path}`);
    load();
  });
  return (
    <Card variant="card" className="stack dpub" dir="auto">
      <b>📁 {L("תיקיית פרסום", "Publish folder")}</b>
      <p className="small muted">{L("המחשב כותב כל עיצוב מאושר לתיקייה משלו (הלוח, התמונות ו-meta.json) ו-index.json אחד לכל פרסום, כדי ש-Claude יקרא אותם.", "The PC writes each approved design to its own folder (the board, its pictures and meta.json) plus one index.json per batch, so Claude can read them.")}</p>
      <p className="small muted dpub-hint">☁ {L("לשמור ב-Google Drive: התקינו את Google Drive למחשב ובחרו כאן תיקייה בתוך \"הכונן שלי\", למשל ", "To land them in Google Drive: install Google Drive for desktop and pick a folder inside \"My Drive\" here, for example ")}<bdi dir="ltr">G:\My Drive\KesherAI</bdi>{L(". Claude קורא אותה דרך מחבר Drive, בלי הרשאת תיקייה. KesherAI עצמו לא מתחבר ל-Drive ולא שומר סיסמאות או אסימונים.", ". Claude reads it through its Drive connector, with no folder grant. KesherAI itself does not sign in to Drive and stores no passwords or tokens.")}</p>
      {info && (
        <div className="row wrap">
          <PathText path={info.dir} />
          <Button type="button" className="ghost dpub-copy" aria-label={L("העתק נתיב", "Copy path")} onClick={() => copyPath(info.dir)}>⧉ {L("העתק", "Copy")}</Button>
          {info.isDefault && <span className="small muted">{L("ברירת מחדל", "default")}</span>}
        </div>
      )}
      {info && <CheckLine check={info.check} />}
      {info && (
        <Switch
          checked={info.drive.on}
          disabled={busy || (!info.drive.available && !info.drive.on)}
          onChange={(on) => run(async () => { await api(`${INFO_URL}/drive`, { method: "PUT", body: { on } }); load(); })}
          label={<>{L("העתק כל פרסום גם ל-Google Drive שלי (בחיבור ה-Google שכבר קיים; נוצרת תיקייה \"KesherAI designs\")", "Also copy every batch to my Google Drive (uses the Google sign-in you already made; a folder \"KesherAI designs\" is made)")}{!info.drive.available && !info.drive.on ? ` — ${L("התחברו ל-Google בהגדרות קודם", "sign in to Google in Settings first")}` : ""}</>}
        />
      )}
      {edit ? (
        <div className="stack">
          <input type="text" dir="ltr" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="~/.kesher/design-publish" aria-label={L("תיקיית פרסום", "Publish folder")} className="dpub-input" />
          <div className="row wrap">
            <Button variant="primary" type="button" disabled={busy || !draft.trim()} onClick={() => save(draft)}>{L("שמור", "Save")}</Button>
            <Button type="button" disabled={busy} onClick={() => save("")}>{L("ברירת מחדל", "Use default")}</Button>
            <Button type="button" className="ghost" onClick={() => setEdit(false)}>{L("ביטול", "Cancel")}</Button>
          </div>
        </div>
      ) : (
        <div className="row wrap">
          <Button type="button" onClick={() => { setDraft(info?.isDefault ? "" : info?.dir ?? ""); setEdit(true); }}>✎ {L("בחר תיקייה אחרת", "Pick another folder")}</Button>
        </div>
      )}
      {withBatch && <PublishAllBox approved={approved} reload={() => { reload(); load(); }} />}
      <b className="small">{L("מ-Gemini", "From Gemini")} ({info?.incoming.length ?? 0})</b>
      {!info?.incoming.length && <p className="small muted">{L("אין לוחות ש-Gemini שמר.", "No boards saved by Gemini.")}</p>}
      {info?.incoming.slice(0, 20).map((b) => (
        <div key={b.file} className="row wrap dpub-incoming">
          <div className="stack grow dpub-main">
            <span dir="auto" className="dpub-title">{b.title}{b.partial ? ` · ${L("חלקי", "partial")}` : ""}</span>
            {b.folder && <span className="small muted dpub-linetext" dir="auto">📁 {when(b.folder.at)} · <bdi dir="ltr">{b.folder.path}</bdi></span>}
          </div>
          <Button type="button" disabled={busy} onClick={() => one(b.file)}>📁 {b.folder ? L("כתוב שוב", "Write again") : L("פרסם לתיקייה", "Publish to folder")}</Button>
        </div>
      ))}
    </Card>
  );
}

/**
 * The chat card of the `design_publish_status` tool (design-publish-surface.ts): read only. The folder and whether it
 * can be written to, the approved designs waiting and the last batch, live from the PC; "Open" goes to the Designs tab,
 * where the batch button acts directly (no chat message, no model turn).
 */
export function PublishStatusCard() {
  const { info, load } = useFolderInfo();
  return (
    <Card variant="bare" className="item-card dpub-card" dir="auto">
      <div className="row">
        <span className="item-card-icon" aria-hidden="true">📁</span>
        <span className="item-card-text grow">
          <strong>{L("תיקיית פרסום עיצובים", "Design publish folder")}</strong>
          <small>{info ? L(`${info.approved} מאושרים ממתינים`, `${info.approved} approved waiting`) : L("טוען…", "Loading…")}</small>
        </span>
        <a className="button" href="#/task-inbox?design">{L("לעיצובים", "Designs")} ›</a>
      </div>
      {info && <PathText path={info.dir} />}
      {info && <CheckLine check={info.check} />}
      {info?.lastBatch && <BatchLine r={info.lastBatch} driveShown={!!info.lastDrive} />}
      {info?.lastDrive && <DriveCopy view={info.lastDrive} reload={load} />}
    </Card>
  );
}

/** The same status in the side panel (full screen on the phone), with the folder panel's setting beside it. */
export function PublishStatusPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">📁 {L("תיקיית פרסום עיצובים", "Design publish folder")}</strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><PublishStatusCard /></div>
    </div>
  );
}
