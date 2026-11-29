import { useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type Kind = "connector" | "extension" | "marketplace" | "plugin" | "skill" | "command";
interface Item { id: string; kind: Kind; name: string; detail?: string; have: boolean; expect: "works" | "partly"; why?: string }
interface Result { id: string; status: "works" | "partly" | "not"; why?: string }

const GROUPS: Array<[Kind, string, string]> = [
  ["connector", "מחברים ושרתי MCP", "Connectors and MCP servers"],
  ["extension", "הרחבות של Claude Desktop", "Claude Desktop extensions"],
  ["marketplace", "חנויות תוספים", "Plugin marketplaces"],
  ["plugin", "תוספים של Claude Code", "Claude Code plugins"],
  ["skill", "כישורים", "Skills"],
  ["command", "פקודות", "Commands"],
];

/** How a result reads: works, partly (the reason follows) or not (the reason follows). */
const STATUS: Record<Result["status"], [string, string, string]> = {
  works: ["✓ עובד", "✓ Works", "good"],
  partly: ["◐ חלקית", "◐ Partly", "warn"],
  not: ["✕ לא יובא", "✕ Not imported", "bad"],
};

/**
 * "Import from Claude": one checklist of what Claude Desktop and Claude Code left on this PC (connectors, extensions,
 * plugins and marketplaces, skills, commands); tick what to bring, and each item gets a result with its reason. Nothing is
 * read from the phone's side: the PC looks, and the page only gets names. Importing happens on the PC.
 */
export function ClaudeImportPage() {
  const remote = isRemote();
  const [items, setItems] = useState<Item[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const scan = async () => {
    try {
      const r = await api<{ items: Item[] }>("/api/claude-import");
      setItems(r.items);
      setPicked((p) => (p.size ? p : new Set(r.items.filter((i) => !i.have).map((i) => i.id))));
    } catch (e) {
      setError((e as Error).message);
      setItems([]);
    }
  };
  useEffect(() => void scan(), []);

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ results: Result[] }>("/api/claude-import", { method: "POST", body: { ids: [...picked] } });
      setResults(Object.fromEntries(r.results.map((x) => [x.id, x])));
      await scan();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; });
  const counts = Object.values(results).reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {} as Partial<Record<Result["status"], number>>);

  return (
    <div className="page stack claude-import">
      <h1>{L("ייבוא מ-Claude", "Import from Claude")}</h1>
      <p className="muted" dir="auto">{L("KesherAI מוצא מה שכבר הגדרתם ב-Claude Desktop וב-Claude Code במחשב הזה. הקבצים רק נקראים; סודות לא מועתקים.", "KesherAI finds what you already set up in Claude Desktop and Claude Code on this PC. The files are only read; secrets are not copied.")}</p>
      {remote && <p className="muted small" dir="auto">{L("הרשימה מוצגת מהמחשב. הייבוא עצמו נעשה במחשב.", "The list comes from the PC. The import itself happens on the PC.")}</p>}
      {items === null && <div className="page-loading" aria-busy="true" />}
      {items?.length === 0 && !error && <p className="muted">{L("לא נמצא כלום לייבוא.", "Nothing to import was found.")}</p>}
      {GROUPS.map(([kind, he, en]) => {
        const rows = (items ?? []).filter((i) => i.kind === kind);
        return rows.length === 0 ? null : (
          <section key={kind} className="card stack">
            <h2>{L(he, en)} · {rows.length}</h2>
            <ul className="list">
              {rows.map((i) => {
                const r = results[i.id];
                return (
                  <li key={i.id} className="claude-import-row">
                    <label className="row mcp-found-item">
                      <input type="checkbox" checked={picked.has(i.id)} disabled={remote || busy} onChange={(e) => toggle(i.id, e.target.checked)} />
                      <span className="grow">
                        <strong dir="auto">{i.name}</strong> {i.detail && <span className="muted small" dir="ltr">{i.detail}</span>}
                        {i.have && <span className="pill">{L("כבר ב-KesherAI", "Already in KesherAI")}</span>}
                        {!r && i.why && <span className="muted small" dir="auto">{L("צפוי: חלקית — ", "Expected: partly — ")}{i.why}</span>}
                        {r && <span className={`pill ${STATUS[r.status][2]}`}>{getLocale() === "he" ? STATUS[r.status][0] : STATUS[r.status][1]}</span>}
                        {r?.why && <span className="muted small" dir="auto">{r.why}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {error && <p className="error small" role="alert">{error}</p>}
      {Object.keys(results).length > 0 && <p className="small" role="status">{L(`${counts.works ?? 0} עובדים · ${counts.partly ?? 0} חלקית · ${counts.not ?? 0} לא יובאו`, `${counts.works ?? 0} work · ${counts.partly ?? 0} partly · ${counts.not ?? 0} not imported`)}</p>}
      {!remote && (items?.length ?? 0) > 0 && (
        <div className="row claude-import-bar">
          <button type="button" className="primary" disabled={!picked.size || busy} onClick={() => void run()}>{busy ? L("מייבא…", "Importing…") : L(`ייבוא ${picked.size}`, `Import ${picked.size}`)}</button>
          <button type="button" disabled={busy} onClick={() => setPicked(new Set((items ?? []).filter((i) => !i.have).map((i) => i.id)))}>{L("בחירת החדשים", "Select the new ones")}</button>
          <button type="button" disabled={busy} onClick={() => setPicked(new Set())}>{L("ניקוי", "Clear")}</button>
        </div>
      )}
    </div>
  );
}
