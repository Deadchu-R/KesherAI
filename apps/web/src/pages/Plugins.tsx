import { useEffect, useState } from "react";
import { api } from "../api";
import { refreshPluginUi } from "../plugins";
import { getLocale, t } from "../i18n";
import { toast } from "../library";
import { PluginStore } from "./PluginStore";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

interface Installed {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  permissions: string[];
  /** Its code runs in its own process; files: whether files outside its folders are closed to it. */
  isolation?: { process: boolean; files: boolean };
  uses?: string[];
  status: "active" | "disabled" | "error";
  error?: string;
  ui?: { pages: unknown[]; panels: unknown[]; styles: unknown[]; composerActions: unknown[] };
  programs?: Array<{ name: string }>;
  removable?: boolean;
  /** Loaded from a folder she is developing (reloads on every change). */
  dev?: boolean;
  dir?: string;
}

interface CatalogItem {
  repo: string;
  description: string;
  stars: number;
  url: string;
}

/** Installed plugins and mods (on/off, remove), installing from Git, and the public catalog. */
interface Preview {
  source: string;
  repo: string;
  url?: string;
  known: boolean;
  official?: boolean;
  stars?: number;
  updatedAt?: string;
  license?: string | null;
  manifest?: { id: string; name: string; version: string; author: string | null; description: string; permissions: string[]; runsCode: boolean; programs: string[] };
  warnings: string[];
}

/** The preview's warnings in Hebrew (by their English start). */
const WARN_HE: Record<string, string> = {
  "Not checked by the KesherAI project: anyone can publish a plugin.": "לא נבדק על ידי פרויקט KesherAI: כל אחד יכול לפרסם תוסף.",
  "Runs its own code on this computer, with the same access as KesherAI.": "מריץ קוד משלו במחשב הזה, עם אותה גישה כמו KesherAI.",
  "Asks to run programs and commands.": "מבקש להריץ תוכנות ופקודות.",
  "Asks to reach the internet.": "מבקש גישה לאינטרנט.",
  "Asks to read and write files.": "מבקש לקרוא ולכתוב קבצים.",
  "It has no licence.": "אין לו רישיון.",
  "The repository is archived": "המאגר בארכיון (לא מתוחזק יותר).",
  "The repository is new": "המאגר חדש.",
  "Not on GitHub: KesherAI cannot show what it does before installing. Install only if you trust where it comes from.": "לא ב-GitHub: אי אפשר להראות מראש מה הוא עושה. התקן רק אם אתה סומך על המקור.",
};

/** The Plugins page: installed plugins (on, off, remove), the catalog, and installing from GitHub with a look first. */
export function PluginsPage() {
  const [list, setList] = useState<Installed[]>([]);
  const [catalog, setCatalog] = useState<CatalogItem[] | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const he = getLocale() === "he";
  const [source, setSource] = useState("");
  /** What a plugin would do, shown before it is installed. */
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = () => api<Installed[]>("/api/plugins").then(setList, () => undefined);
  useEffect(() => {
    void load();
    api<{ official: CatalogItem[]; community: CatalogItem[] }>("/api/plugins/catalog").then((c) => setCatalog([...c.official, ...c.community]), (e: Error) => setCatalogError(e.message));
  }, []);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError("");
    try {
      await fn();
      await load();
      await refreshPluginUi();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  /** First: what it would do (permissions, code, licence, checked or not); then the user installs it. */
  const check = (src: string) =>
    run(`check:${src}`, async () => {
      setPreview({ ...(await api<Preview>(`/api/plugins/preview?source=${encodeURIComponent(src)}`)), source: src });
    });
  const install = (src: string) =>
    run(`install:${src}`, async () => {
      setPreview(null);
      await api("/api/plugins/install", { method: "POST", body: { source: src } });
      toast(getLocale() === "he" ? "התוסף הותקן כבוי. בדוק מה הוא מבקש, ואז הפעל אותו." : "The plugin was installed turned off. Check what it asks for, then turn it on.");
    });

  const adds = (p: Installed) =>
    [
      p.ui?.pages.length ? t("plAddsPages", { n: p.ui.pages.length }) : "",
      p.ui?.panels.length ? t("plAddsPanels", { n: p.ui.panels.length }) : "",
      p.ui?.styles.length ? t("plAddsStyles") : "",
      p.ui?.composerActions.length ? t("plAddsActions", { n: p.ui.composerActions.length }) : "",
      p.programs?.length ? t("plAddsPrograms", { list: p.programs.map((x) => x.name).join(", ") }) : "",
    ].filter(Boolean);

  const installedIds = new Set(list.map((p) => p.id));

  return (
    <div className="page plugins">
      <h1>{t("pluginsTitle")}</h1>
      <p className="muted">{t("pluginsIntro")}</p>

      <Card as="section" variant="card">
        <h2>{t("plInstallTitle")}</h2>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (source.trim()) void check(source.trim()); }}>
          <input className="grow" dir="ltr" placeholder="owner/repo  ·  https://github.com/owner/repo" value={source} onChange={(e) => setSource(e.target.value)} aria-label={t("plInstallTitle")} />
          <Button variant="primary" type="submit" disabled={!source.trim() || !!busy}>{busy.startsWith("install:") ? t("plInstalling") : t("plInstall")}</Button>
        </form>
        <p className="muted small">{t("plInstallNote")}</p>
        {error && <p className="error">{error}</p>}
        {preview && (
          <div className="pl-preview" role="dialog" aria-label={he ? "לפני ההתקנה" : "Before installing"}>
            <div className="row">
              <strong className="grow">{preview.manifest?.name ?? preview.repo}</strong>
              {preview.official ? <span className="pill good">{he ? "✓ נבדק על ידי KesherAI" : "✓ Checked by KesherAI"}</span> : <span className="pill bad">{he ? "לא נבדק" : "Not checked"}</span>}
            </div>
            {preview.manifest && (
              <p className="muted small" dir="ltr">
                v{preview.manifest.version}{preview.manifest.author ? ` · ${preview.manifest.author}` : ""}{preview.license ? ` · ${preview.license}` : ""}{preview.stars !== undefined ? ` · ★ ${preview.stars}` : ""}{preview.updatedAt ? ` · ${new Date(preview.updatedAt).toLocaleDateString()}` : ""}
              </p>
            )}
            {preview.manifest?.description && <p dir="auto">{preview.manifest.description}</p>}
            {preview.warnings.length > 0 && (
              <ul className="pl-warn">{preview.warnings.map((w) => <li key={w}>⚠ {he ? (Object.entries(WARN_HE).find(([k]) => w.startsWith(k))?.[1] ?? w) : w}</li>)}</ul>
            )}
            {preview.url && <a href={preview.url} target="_blank" rel="noopener noreferrer">{he ? "לראות את הקוד ב-GitHub" : "See the code on GitHub"}</a>}
            <div className="row">
              <Button type="button" onClick={() => setPreview(null)}>{he ? "ביטול" : "Cancel"}</Button>
              <Button variant="primary" type="button" disabled={!!busy} onClick={() => void install(preview.source).then(() => setSource(""))}>{he ? "התקן (כבוי)" : "Install (turned off)"}</Button>
            </div>
          </div>
        )}
      </Card>

      <Card as="section" variant="card">
        <h2>{t("plInstalled")}</h2>
        {list.length === 0 && <p className="muted">{t("plNone")}</p>}
        <ul className="plugin-list">
          {list.map((p) => (
            <li key={p.id} className={p.status}>
              <div className="pl-main">
                <strong>{p.name}</strong> <span className="muted small" dir="ltr">v{p.version}{p.author ? ` · ${p.author}` : ""}</span>
                {p.dev && <span className="chip small" title={p.dir}>🛠 {getLocale() === "he" ? "בפיתוח" : "in development"}</span>}
                {p.dev && p.error && <p className="small" dir="ltr" style={{ color: "var(--danger, #f08a8a)" }}>{p.error}</p>}
                {p.description && <p className="muted small" dir="auto">{p.description}</p>}
                {adds(p).length > 0 && <p className="small">{adds(p).join(" · ")}</p>}
                {p.permissions.length > 0 && (
                  <p className="small pl-perms">
                    {t("plPermissions")} {p.permissions.map((x) => <span key={x} className="pill bad">{t(x === "shell" ? "plPermShell" : x === "network" ? "plPermNetwork" : "plPermFiles")}</span>)}
                  </p>
                )}
                {(p.uses?.length ?? 0) > 0 && (
                  <p className="small">
                    {getLocale() === "he" ? "משתמש במודלים המקומיים:" : "Uses your local models:"} {p.uses!.map((x) => <span key={x} className="pill">{getLocale() === "he" ? ({ chat: "צ'אט", image: "תמונות", speech: "דיבור" } as Record<string, string>)[x] ?? x : x}</span>)}
                  </p>
                )}
                {p.isolation?.process && (
                  <p className="muted small">
                    {getLocale() === "he"
                      ? `🛡 רץ בתהליך נפרד, ומקבל רק את מה שביקש${p.isolation.files ? "; קבצים: רק התיקיות שלו" : "; קבצים: הגישה לא מוגבלת במחשב הזה"}.`
                      : `🛡 Runs in its own process with only what it asked for${p.isolation.files ? "; files: only its own folders" : "; files: not limited on this computer"}.`}
                  </p>
                )}
                {p.status === "error" && <p className="error small">{p.error}</p>}
              </div>
              <div className="pl-actions">
                <label className="switch">
                  <input type="checkbox" checked={p.status !== "disabled"} disabled={!!busy} onChange={(e) => {
                    const on = e.target.checked;
                    // A plugin from the internet runs its code on this computer: say so before it starts.
                    if (on && p.removable && !confirm(getLocale() === "he" ? `להפעיל את "${p.name}"${p.author ? ` של ${p.author}` : ""}? הקוד שלו ירוץ בתהליך נפרד, רק עם מה שהוא ביקש${p.permissions.length ? ` (${p.permissions.join(", ")})` : " (בלי רשת, בלי תוכנות ובלי קבצים מחוץ לתיקיות שלו)"}. הפעל רק תוסף ממקור שאתה סומך עליו.` : `Turn on "${p.name}"${p.author ? ` by ${p.author}` : ""}? Its code runs in its own process with only what it asked for${p.permissions.length ? ` (${p.permissions.join(", ")})` : " (no network, no programs, no files outside its folders)"}. Only turn on plugins from people you trust.`)) return;
                    void run(`toggle:${p.id}`, () => api(`/api/plugins/${p.id}`, { method: "PUT", body: { enabled: on } }));
                  }} />
                  <span>{p.status === "disabled" ? t("plOff") : t("plOn")}</span>
                </label>
                {p.removable && <button type="button" className="link-btn" disabled={!!busy} onClick={() => void run(`rm:${p.id}`, () => api(`/api/plugins/${p.id}`, { method: "DELETE" }))}>{t("remove")}</button>}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <PluginStore />

      <Card as="section" variant="card">
        <h2>{t("plCatalog")}</h2>
        <p className="muted small">{t("plCatalogNote")}</p>
        {catalogError && <p className="muted">{catalogError}</p>}
        {catalog && catalog.length === 0 && <p className="muted">{t("plCatalogEmpty")}</p>}
        <ul className="plugin-list">
          {catalog?.map((c) => (
            <li key={c.repo}>
              <div className="pl-main">
                <a href={c.url} target="_blank" rel="noreferrer" dir="ltr"><strong>{c.repo}</strong></a> <span className="muted small">★ {c.stars}</span>
                {c.description && <p className="muted small" dir="auto">{c.description}</p>}
              </div>
              <div className="pl-actions">
                {installedIds.has(c.repo.split("/")[1] ?? "") ? (
                  <span className="muted small">{t("plInstalledTag")}</span>
                ) : (
                  <Button type="button" disabled={!!busy} onClick={() => void check(c.repo)}>{busy === `install:${c.repo}` ? t("plInstalling") : t("plInstall")}</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <Card as="section" variant="card">
        <h2>{t("plMake")}</h2>
        <p className="muted" dir="auto">{t("plMakeText")}</p>
        <a href="https://github.com/Deadchu-R/KesherAI/blob/main/docs/PLUGINS.md" target="_blank" rel="noreferrer">{t("plGuide")}</a>
        <DevFolders onChange={() => void load().then(() => refreshPluginUi())} />
      </Card>
    </div>
  );
}

/**
 * Plugins she is developing (RESEARCH_LOG "Open source", like Zed's "Install Dev Extension"): a folder with a
 * kesher-plugin.json is loaded from where it is, and reloads a moment after any file in it changes.
 */
function DevFolders({ onChange }: { onChange: () => void }) {
  const he = getLocale() === "he";
  const [folders, setFolders] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const [error, setError] = useState("");
  useEffect(() => void api<{ folders: string[] }>("/api/plugins/dev").then((r) => setFolders(r.folders), () => undefined), []);
  const send = async (body: { folder: string; remove?: boolean }) => {
    setError("");
    try {
      const r = await api<{ folders: string[] }>("/api/plugins/dev", { method: "POST", body });
      setFolders(r.folders);
      setFolder("");
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="stack" style={{ marginTop: "var(--sp-3)" }}>
      <b className="small">🛠 {he ? "טעינת תיקייה (פיתוח)" : "Load a folder (development)"}</b>
      <p className="muted small">{he ? "תיקייה עם kesher-plugin.json נטענת מהמקום שלה ונטענת מחדש בכל שמירה. ליצירת תיקייה: pnpm create-plugin <id> --dir <תיקייה>." : "A folder with kesher-plugin.json loads from where it is and reloads on every save. To make one: pnpm create-plugin <id> --dir <folder>."}</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (folder.trim()) void send({ folder: folder.trim() }); }}>
        <input dir="ltr" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={"C:\\dev\\my-plugin"} aria-label={he ? "נתיב התיקייה" : "Folder path"} style={{ flex: 1, minWidth: 0 }} />
        <Button type="submit" disabled={!folder.trim()}>{he ? "טעינה" : "Load"}</Button>
      </form>
      {error && <p className="small" role="alert">{error}</p>}
      {folders.map((f) => (
        <div key={f} className="row small">
          <span dir="ltr" className="mono grow" style={{ overflowWrap: "anywhere" }}>{f}</span>
          <Button type="button" className="small" onClick={() => void send({ folder: f, remove: true })}>{he ? "הסרה" : "Remove"}</Button>
        </div>
      ))}
    </div>
  );
}
