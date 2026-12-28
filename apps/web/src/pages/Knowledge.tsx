import { useEffect, useState } from "react";
import { api } from "../api";
import { startPolling } from "../poll";
import { getLocale, he$ } from "../i18n";
import { desktop, toast } from "../library";
import { categoryStyle } from "../category-hue";
import { groupBases, type KbKind } from "../knowledge-groups";
import { Segmented } from "../ui/Segmented";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";
import { HomeNetPanel } from "../HomeNetPanel";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Semantic { active: string | null; usable: boolean; builtIn: boolean; phase?: string; message?: string; model: { name: string; sizeGb: number }; found?: { name: string; source: string } }
interface Base { id: string; name: string; description?: string; folders: string[]; urls: string[]; files: number; passages: number; embedded?: number; indexing: boolean; indexedAt: string | null; error: string | null; size?: number }
interface Hit { base: string; source: string; page: number; text: string; score: number }

/** Bytes as KB/MB/GB. */
const formatSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

/** One base: its folders and pages, editable. */
function BaseForm({ base, onDone }: { base?: Base; onDone: () => void }) {
  const [name, setName] = useState(base?.name ?? "");
  const [description, setDescription] = useState(base?.description ?? "");
  const [folders, setFolders] = useState((base?.folders ?? []).join("\n"));
  const [urls, setUrls] = useState((base?.urls ?? []).join("\n"));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api("/api/knowledge", { method: "POST", body: { ...(base ? { id: base.id } : {}), name, description, folders: lines(folders), urls: lines(urls) } });
      onDone();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card as="form" variant="card" className="kb-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>{L("שם", "Name")}<input value={name} onChange={(e) => setName(e.target.value)} placeholder={L("למשל: מסמכי העבודה", "e.g. Work documents")} autoFocus /></label>
      <label>{L("על מה זה (עוזר למודל לדעת מתי לחפש כאן)", "What it's about (helps the model know when to look here)")}<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <label>
        {L("תיקיות, אחת בכל שורה", "Folders, one per line")}
        <textarea dir="ltr" rows={3} value={folders} onChange={(e) => setFolders(e.target.value)} placeholder="C:\\Users\\me\\Documents\\Handbook" />
      </label>
      {desktop() && (
        <div className="row">
          <Button onClick={() => void desktop()!.pickFolder().then((f) => f && setFolders((v) => (v.trim() ? `${v.trim()}\n${f}` : f)))}>{L("הוסף תיקייה…", "Add folder…")}</Button>
        </div>
      )}
      <label>
        {L("דפי אינטרנט, אחד בכל שורה (נטענים מחדש פעם ביום)", "Web pages, one per line (fetched again daily)")}
        <textarea dir="ltr" rows={3} value={urls} onChange={(e) => setUrls(e.target.value)} placeholder="https://docs.unity3d.com/Manual/index.html" />
      </label>
      <p className="muted small">{L("PDF, Word, Markdown, טקסט, HTML, CSV וקוד. תיקיות כמו node_modules ו-Library מדולגות. המסמכים נשארים במחשב.", "PDF, Word, Markdown, text, HTML, CSV and code. Folders like node_modules and Library are skipped. Your documents stay on this computer.")}</p>
      <div className="row">
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || (!lines(folders).length && !lines(urls).length)}>{base ? L("שמור", "Save") : L("צור ואנדקס", "Create and index")}</Button>
        <Button onClick={onDone}>{L("ביטול", "Cancel")}</Button>
      </div>
    </Card>
  );
}

/**
 * Knowledge: the user's folders and web pages, kept indexed, which every
 * chat and agent can search (`search_knowledge`) and cite.
 */
export function KnowledgePage() {
  const [bases, setBases] = useState<Base[] | null>(null);
  const [sem, setSem] = useState<Semantic | null>(null);
  const [editing, setEditing] = useState<Base | "new" | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KbKind | "all">("all");
  const [hits, setHits] = useState<Hit[] | null>(null);
  // The short query the small model searched for instead of a long question (Settings › Model team › light jobs).
  const [rewritten, setRewritten] = useState<string | undefined>();
  const load = () => api<{ bases: Base[]; semantic: Semantic }>("/api/knowledge").then((r) => { setBases(r.bases); setSem(r.semantic); }, (e: Error) => toast(e.message));
  // Every 4 s while shown, 10 s while the tab is hidden, never two reads at once (poll.ts).
  useEffect(() => {
    return startPolling(load, 4000);
  }, []);
  const search = async () => {
    if (!query.trim()) return;
    try {
      const r = await api<{ hits: Hit[]; rewritten?: string }>("/api/knowledge/search", { method: "POST", body: { query } });
      setHits(r.hits);
      setRewritten(r.rewritten);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (b: Base) => {
    if (!confirm(L(`למחוק את "${b.name}"? המסמכים עצמם לא יימחקו.`, `Delete "${b.name}"? Your documents are not deleted.`))) return;
    await api(`/api/knowledge/${b.id}`, { method: "DELETE" }).catch((e: Error) => toast(e.message));
    void load();
  };
  const reindex = async (b: Base) => {
    await api(`/api/knowledge/${b.id}/reindex`, { method: "POST" }).catch((e: Error) => toast(e.message));
    void load();
  };
  return (
    <div className="page knowledge">
      <div className="page-head">
        <h1>{L("ידע", "Knowledge")}</h1>
        <p className="muted">{L("תיקיות ודפי אינטרנט שכל צ׳אט וסוכן יכולים לחפש בהם ולענות מהם, עם מקור לכל עובדה. האינדקס מתעדכן לבד כשקבצים משתנים.", "Folders and web pages every chat and agent can search and answer from, citing the source of each fact. The index updates itself when files change.")}</p>
      </div>
      {sem && (
        <Card as="section" variant="card" className="kb-sem">
          <div className="row">
            <strong className="grow">{L("חיפוש לפי משמעות", "Search by meaning")}</strong>
            {sem.usable ? <span className="pill good">{L("פעיל", "On")}</span> : null}
          </div>
          <p className="muted small">
            {sem.usable
              ? L(`המודל ${sem.active?.split("/").pop()} מבין שאלות גם כשאין בהן אותן מילים כמו במסמך ("איך מקבלים את הכסף בחזרה" ימצא את מדיניות ההחזרים).`, `${sem.active?.split("/").pop()} understands questions even without the document's exact words ("how do I get my money back" finds the refund policy).`)
              : sem.found
                ? <>{L("כרגע החיפוש לפי מילים. מודל ה־Embeddings ", "Search is by words now. The embedding model ")}<bdi dir="ltr">{sem.found.name}</bdi>{L(` כבר נמצא במחשב (${sem.found.source}): הוא ירוץ במנוע של KesherAI ויחפש לפי משמעות, בלי הורדה.`, ` is already on this computer (${sem.found.source}): it runs in KesherAI's engine and searches by meaning, no download.`)}</>
                : <>{L("כרגע החיפוש לפי מילים. מודל Embeddings קטן ", "Search is by words now. A small embedding model ")}<bdi dir="ltr">({sem.model.name}, {sem.model.sizeGb} GB)</bdi>{L(", שמבין גם עברית, ירוץ במחשב ויחפש לפי משמעות.", ", Hebrew too, runs on this computer and searches by meaning.")}</>}
          </p>
          {!sem.usable && !sem.phase && <div className="row"><Button variant="primary" onClick={() => void api<Semantic>("/api/knowledge/semantic/setup", { method: "POST" }).then(setSem, (e: Error) => toast(e.message))}>{L("הפעלת חיפוש לפי משמעות", "Turn on search by meaning")}</Button></div>}
          {sem.message && <p className={sem.phase === "error" ? "error small" : "muted small"}>{sem.message}</p>}
        </Card>
      )}
      <HomeNetPanel />
      {editing ? (
        <BaseForm base={editing === "new" ? undefined : editing} onDone={() => { setEditing(null); void load(); }} />
      ) : (
        <div className="row"><Button variant="primary" onClick={() => setEditing("new")}>{L("+ מאגר ידע חדש", "+ New knowledge base")}</Button></div>
      )}
      {bases && !bases.length && !editing && <p className="muted">{L("עוד אין מאגרים. צרו אחד מתיקיית מסמכים — אחר כך פשוט שאלו בצ׳אט.", "No knowledge bases yet. Make one from a folder of documents, then just ask in any chat.")}</p>}
      {!!bases && bases.length > 1 && (
        <Segmented aria-label={L("סוג מאגר", "Kind of base")} value={kind} onChange={setKind} options={[
          { id: "all", label: L("הכול", "All") },
          { id: "folders", label: L("תיקיות", "Folders") },
          { id: "web", label: L("אינטרנט", "Web") },
          { id: "mixed", label: L("מעורב", "Both") },
        ]} />
      )}
      {bases && groupBases(bases, kind).map((g) => (
        <div key={g.kind} className="kb-group cat-coded" style={categoryStyle(g.kind, document.documentElement.dataset.light === "1")}>
          <h2>{{ folders: L("תיקיות", "Folders"), web: L("דפי אינטרנט", "Web pages"), mixed: L("תיקיות ואינטרנט", "Folders and web") }[g.kind]}</h2>
          {g.bases.map((b) => (
            <Card as="section" variant="card" key={b.id} className="kb-base">
              <div className="row">
                <strong>{b.name}</strong>
                <span className="muted small">
                  {b.indexing ? L("מאנדקס…", "Indexing…") : L(`${b.files === 1 ? "קובץ אחד" : `${b.files} קבצים`} · ${b.passages} קטעים${b.embedded ? ` · ${b.embedded} לפי משמעות` : ""}${b.size ? ` · ${formatSize(b.size)}` : ""}`, `${b.files} files · ${b.passages} passages${b.embedded ? ` · ${b.embedded} by meaning` : ""}${b.size ? ` · ${formatSize(b.size)}` : ""}`)}
                  {b.indexedAt && !b.indexing ? ` · ${new Date(b.indexedAt).toLocaleTimeString(getLocale() === "he" ? "he-IL" : undefined, { hour: "2-digit", minute: "2-digit" })}` : ""}
                </span>
                <span className="grow" />
                <Button onClick={() => void reindex(b)} disabled={b.indexing}>{L("אנדקס מחדש", "Re-index")}</Button>
                <Button onClick={() => setEditing(b)}>{L("עריכה", "Edit")}</Button>
                <Button onClick={() => void remove(b)}>{L("מחיקה", "Delete")}</Button>
              </div>
              {b.description && <p className="muted small">{b.description}</p>}
              <ul className="kb-sources" dir="ltr">
                {[...b.folders, ...b.urls].map((s) => <li key={s}>{s}</li>)}
              </ul>
              {b.error && <p className="error small">{b.error}</p>}
            </Card>
          ))}
        </div>
      ))}
      {!!bases?.length && (
        <Card as="section" variant="card">
          <form className="row" onSubmit={(e) => { e.preventDefault(); void search(); }}>
            <input className="grow" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={L("נסו חיפוש — כך המודל רואה את הידע שלכם", "Try a search — this is what the model sees")} />
            <Button type="submit">{L("חיפוש", "Search")}</Button>
          </form>
          {hits && rewritten && <p className="muted small kb-rewritten" dir="auto" style={{ overflowWrap: "anywhere", minWidth: 0 }}>{L("חיפשתי: ", "Searched for: ")}<bdi>{rewritten}</bdi></p>}
          {hits && !hits.length && <p className="muted">{L("לא נמצא. נסו מילים אחרות.", "Nothing found. Try other words.")}</p>}
          {hits?.map((h, i) => (
            <div key={i} className="kb-hit">
              <div className="muted small" dir="ltr">{h.source}{/^https?:/.test(h.source) ? "" : `, p. ${h.page}`} · {h.base}</div>
              <p dir="auto">{h.text.length > 500 ? `${h.text.slice(0, 500)}…` : h.text}</p>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
