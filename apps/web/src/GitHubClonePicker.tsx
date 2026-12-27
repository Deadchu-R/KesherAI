import { useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { refreshLibrary, toast } from "./library";
import { Button } from "./ui/Button.js";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One row of `GET /api/github/repos/all`. */
interface RepoEntry {
  name: string;
  private: boolean;
  pushedAt?: string;
}

/**
 * Filters the picker's list by the typed text (case-insensitive, anywhere in `owner/name`).
 *
 * @param list - The account's repositories.
 * @param q - The search text.
 * @returns The matching rows, in the server's order (most recently pushed first).
 */
export function filterRepos(list: RepoEntry[], q: string): RepoEntry[] {
  const t = q.trim().toLowerCase();
  return t ? list.filter((r) => r.name.toLowerCase().includes(t)) : list;
}

/**
 * GitHub card › "Clone a repository": the account's repositories (search, private mark) and a Clone button per row.
 * The clone runs on the PC (`POST /api/github/clone`) and the folder is added to Projects in the sidebar. On the PC
 * the target folder can be changed; from the phone the clone goes to the default folder.
 */
export function GitHubClonePicker() {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<RepoEntry[] | null>(null);
  const [parent, setParent] = useState("");
  const [defaultParent, setDefaultParent] = useState("");
  const [q, setQ] = useState("");
  const [cloning, setCloning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = () => {
    setOpen(true);
    setError(null);
    void api<{ repos: RepoEntry[]; defaultParent: string }>("/api/github/repos/all").then(
      (r) => {
        setList(r.repos);
        setDefaultParent(r.defaultParent);
      },
      (e: Error) => setError(e.message),
    );
  };
  const clone = (repo: string) => {
    setCloning(repo);
    setError(null);
    void api<{ name: string }>("/api/github/clone", { method: "POST", body: { repo, ...(parent.trim() && !isRemote() ? { parent: parent.trim() } : {}) } })
      .then(
        (r) => {
          toast(L(`${r.name} שוכפל ונוסף לפרויקטים`, `${r.name} cloned and added to Projects`));
          void refreshLibrary();
        },
        (e: Error) => setError(e.message),
      )
      .finally(() => setCloning(null));
  };

  if (!open) {
    return (
      <div className="row wrap">
        <Button type="button" onClick={show}>{L("שכפל מאגר לפרויקטים", "Clone a repository into Projects")}</Button>
      </div>
    );
  }
  const shown = list ? filterRepos(list, q) : [];
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row wrap">
        <b className="small grow">{L("שכפול מאגר", "Clone a repository")}</b>
        <Button type="button" className="small" onClick={() => setOpen(false)}>{L("סגור", "Close")}</Button>
      </div>
      <input dir="auto" placeholder={L("חיפוש מאגר…", "Search repositories…")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={L("חיפוש מאגר", "Search repositories")} />
      {isRemote() ? (
        defaultParent && <p className="small muted" dir="auto">{L("ישוכפל במחשב אל: ", "Cloned on the PC into: ")}<bdi dir="ltr">{defaultParent}</bdi></p>
      ) : (
        <input dir="ltr" placeholder={defaultParent} value={parent} onChange={(e) => setParent(e.target.value)} aria-label={L("תיקייה לשכפול", "Folder to clone into")} />
      )}
      {error && <p className="small error" dir="auto">{error}</p>}
      {!list && !error && <p className="small muted" dir="auto">{L("טוען…", "Loading…")}</p>}
      {list && shown.length === 0 && <p className="small muted" dir="auto">{L("אין מאגר כזה.", "No matching repository.")}</p>}
      {shown.length > 0 && (
        <ul className="gh-clone-list small">
          {shown.map((r) => (
            <li key={r.name}>
              <bdi className="gh-clone-name" dir="ltr">{r.name}</bdi>
              {r.private && <span className="pill">{L("פרטי", "Private")}</span>}
              <Button type="button" disabled={!!cloning} onClick={() => clone(r.name)}>{cloning === r.name ? L("משכפל…", "Cloning…") : L("שכפל", "Clone")}</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
