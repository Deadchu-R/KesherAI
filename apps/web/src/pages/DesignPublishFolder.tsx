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
import type { Proposal } from "./GeminiDesigns";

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

/** The folder setting and the intake list (`GET /api/design-proposals/publish-folder`). */
interface FolderInfo {
  dir: string;
  isDefault: boolean;
  incoming: IncomingItem[];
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
      <button type="button" className="ghost dpub-copy" aria-label={L("העתק נתיב", "Copy path")} onClick={() => copyPath(p.folder!.path)}>⧉</button>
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
  return <button type="button" disabled={busy} onClick={go}>📁 {p.state === "folder" ? L("כתוב שוב לתיקייה", "Write to folder again") : L("פרסם לתיקייה", "Publish to folder")}</button>;
}

/**
 * The publish folder's panel: the path with a copy button and a field to pick another folder, "Publish all approved",
 * and the "From Gemini" list (boards the Gemini design intake saved) with the same button.
 *
 * @param approved - How many approved designs wait (the count on "Publish all approved").
 * @param reload - Reloads the proposals after a write.
 */
export function PublishFolderPanel({ approved, reload }: { approved: number; reload: () => void }) {
  const [info, setInfo] = useState<FolderInfo | null>(null);
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void api<FolderInfo>("/api/design-proposals/publish-folder").then(setInfo, () => setInfo(null)), []);
  useEffect(() => { load(); }, [load]);
  const run = (job: () => Promise<void>) => {
    setBusy(true);
    void job().catch((e) => toast((e as Error).message)).finally(() => setBusy(false));
  };
  const save = (dir: string) => run(async () => {
    await api("/api/design-proposals/publish-folder", { method: "PUT", body: { dir } });
    setEdit(false);
    load();
  });
  const all = () => run(async () => {
    const r = await api<{ done: unknown[]; failed: Array<{ error: string }> }>("/api/design-proposals/publish-folder/all", { method: "POST", body: {} });
    toast(r.failed.length ? L(`נכתבו ${r.done.length}, נכשלו ${r.failed.length}: ${r.failed[0]!.error}`, `Written ${r.done.length}, failed ${r.failed.length}: ${r.failed[0]!.error}`) : L(`נכתבו ${r.done.length} עיצובים`, `Written ${r.done.length} designs`));
    reload();
  });
  const one = (file: string) => run(async () => {
    const r = await api<{ path: string }>("/api/design-proposals/publish-folder/incoming", { method: "POST", body: { file } });
    toast(`${L("נכתב לתיקייה", "Written to the folder")}: ${r.path}`);
    load();
  });
  return (
    <div className="card stack dpub" dir="auto">
      <b>📁 {L("פרסום לתיקייה", "Publish to folder")}</b>
      <p className="small muted">{L("המחשב כותב כל עיצוב מאושר ל-<תיקייה>/<מזהה>/ (הלוח, התמונות ו-meta.json) כדי ש-Claude יקרא אותו.", "The PC writes each approved design to <folder>/<id>/ (the board, its pictures and meta.json) so Claude can read it.")}</p>
      {info && (
        <div className="row wrap">
          <PathText path={info.dir} />
          <button type="button" className="ghost dpub-copy" aria-label={L("העתק נתיב", "Copy path")} onClick={() => copyPath(info.dir)}>⧉ {L("העתק", "Copy")}</button>
          {info.isDefault && <span className="small muted">{L("ברירת מחדל", "default")}</span>}
        </div>
      )}
      {edit ? (
        <div className="stack">
          <input type="text" dir="ltr" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="~/.kesher/design-publish" aria-label={L("תיקיית פרסום", "Publish folder")} className="dpub-input" />
          <div className="row wrap">
            <button type="button" className="primary" disabled={busy || !draft.trim()} onClick={() => save(draft)}>{L("שמור", "Save")}</button>
            <button type="button" disabled={busy} onClick={() => save("")}>{L("ברירת מחדל", "Use default")}</button>
            <button type="button" className="ghost" onClick={() => setEdit(false)}>{L("ביטול", "Cancel")}</button>
          </div>
        </div>
      ) : (
        <div className="row wrap">
          <button type="button" onClick={() => { setDraft(info?.isDefault ? "" : info?.dir ?? ""); setEdit(true); }}>✎ {L("בחר תיקייה אחרת", "Pick another folder")}</button>
          <button type="button" className="primary" disabled={busy || !approved} onClick={all}>📁 {L(`פרסם את כל המאושרים (${approved})`, `Publish all approved (${approved})`)}</button>
        </div>
      )}
      <b className="small">{L("מ-Gemini", "From Gemini")} ({info?.incoming.length ?? 0})</b>
      {!info?.incoming.length && <p className="small muted">{L("אין לוחות ש-Gemini שמר.", "No boards saved by Gemini.")}</p>}
      {info?.incoming.slice(0, 20).map((b) => (
        <div key={b.file} className="row wrap dpub-incoming">
          <div className="stack grow dpub-main">
            <span dir="auto" className="dpub-title">{b.title}{b.partial ? ` · ${L("חלקי", "partial")}` : ""}</span>
            {b.folder && <span className="small muted dpub-linetext" dir="auto">📁 {when(b.folder.at)} · <bdi dir="ltr">{b.folder.path}</bdi></span>}
          </div>
          <button type="button" disabled={busy} onClick={() => one(b.file)}>📁 {b.folder ? L("כתוב שוב", "Write again") : L("פרסם לתיקייה", "Publish to folder")}</button>
        </div>
      ))}
    </div>
  );
}
