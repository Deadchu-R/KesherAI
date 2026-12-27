import { useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type Kind = "connector" | "extension" | "marketplace" | "plugin" | "skill" | "command" | "agent";
interface Item { id: string; kind: Kind; name: string; detail?: string; have: boolean; expect: "works" | "partly"; why?: string }
interface Result { id: string; status: "works" | "partly" | "not"; why?: string }

const GROUPS: Array<[Kind, string, string]> = [
  ["connector", "מחברים ושרתי MCP", "Connectors and MCP servers"],
  ["extension", "הרחבות של Claude Desktop", "Claude Desktop extensions"],
  ["marketplace", "חנויות תוספים", "Plugin marketplaces"],
  ["plugin", "תוספים של Claude Code", "Claude Code plugins"],
  ["skill", "כישורים", "Skills"],
  ["command", "פקודות", "Commands"],
  ["agent", "סוכני עזר (נשמרים כפרסונות)", "Sub-agents (saved as personas)"],
];

/** How a result reads: works, partly (the reason follows) or not (the reason follows). */
const STATUS: Record<Result["status"], [string, string, string]> = {
  works: ["✓ עובד", "✓ Works", "good"],
  partly: ["◐ חלקית", "◐ Partly", "warn"],
  not: ["✕ לא יובא", "✕ Not imported", "bad"],
};

interface HookRow { id: string; event: string; matcher?: string; preview: string; timeoutSec: number; type?: "prompt"; supported: boolean; secret: boolean; have: boolean }

/**
 * The hooks in Claude Code's settings file. Nothing is read until the button is pressed; then each hook is shown with its
 * (secret-masked) command, the user ticks, sees a summary and confirms before anything is saved. Imported hooks do not run
 * until they are approved on Connections. Computer only: the phone never gets a command.
 */
function SettingsHooks() {
  const [rows, setRows] = useState<HookRow[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, { status: "partly" | "not"; why: string }>>({});
  const [error, setError] = useState("");
  const look = async () => {
    setBusy(true);
    setError("");
    setResults({});
    try {
      const r = await api<{ hooks: HookRow[] }>("/api/claude-import/hooks");
      setRows(r.hooks);
      setPicked(new Set(r.hooks.filter((h) => h.supported && !h.secret && !h.have).map((h) => h.id)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ results: Array<{ id: string; status: "partly" | "not"; why: string }> }>("/api/claude-import/hooks", { method: "POST", body: { ids: [...picked] } });
      setResults(Object.fromEntries(r.results.map((x) => [x.id, x])));
      setConfirm(false);
      await look().catch(() => undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const chosen = (rows ?? []).filter((h) => picked.has(h.id));
  return (
    <Card as="section" variant="card" className="stack claude-import-hooks">
      <h2>{L("הוקים בהגדרות של Claude Code", "Hooks in Claude Code's settings")}</h2>
      <p className="muted small" dir="auto">{L("הקובץ ‎~/.claude/settings.json נקרא רק כשלוחצים כאן, ולעולם לא נכתב. סודות שבתוך פקודה מוסתרים והפקודה לא מיובאת. הוקים מיובאים לא רצים עד שתאשרו אותם בחיבורים.", "The file ~/.claude/settings.json is read only when you press here, and never written. Secrets inside a command are hidden and that command is not imported. Imported hooks do not run until you approve them on Connections.")}</p>
      <div className="row"><Button type="button" disabled={busy} onClick={() => void look()}>{rows ? L("קריאה מחדש", "Read again") : L("הצגת ההוקים בהגדרות", "Show the hooks in the settings")}</Button></div>
      {rows && rows.length === 0 && <p className="muted">{L("לא נמצאו הוקים בקובץ ההגדרות.", "No hooks were found in the settings file.")}</p>}
      {rows && rows.length > 0 && (
        <ul className="list">
          {rows.map((h) => {
            const r = results[h.id];
            return (
              <li key={h.id} className="claude-import-row">
                <label className="row mcp-found-item">
                  <input type="checkbox" checked={picked.has(h.id)} disabled={busy || !h.supported || h.secret} onChange={(e) => { setConfirm(false); setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(h.id); else n.delete(h.id); return n; }); }} />
                  <span className="grow">
                    <strong dir="ltr">{h.event}{h.matcher ? ` · ${h.matcher}` : ""}</strong>
                    {h.type === "prompt" && <span className="pill">{L("שאלה למודל המקומי", "Question for the local model")}</span>}
                    {h.have && <span className="pill">{L("כבר ב-KesherAI", "Already in KesherAI")}</span>}
                    {!h.supported && <span className="pill warn">{L("האירוע לא נתמך", "Event not supported")}</span>}
                    {h.secret && <span className="pill warn">{L("יש סוד בפקודה: לא יובא", "Secret in the command: not imported")}</span>}
                    <code className="claude-import-cmd" dir="ltr">{h.preview}</code>
                    {r && <span className={`pill ${r.status === "partly" ? "warn" : "bad"}`}>{r.status === "partly" ? L("◐ נשמר, ממתין לאישור", "◐ Saved, waits for approval") : L("✕ לא יובא", "✕ Not imported")}</span>}
                    {r?.why && <span className="muted small" dir="auto">{r.why}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {confirm && (
        <div className="stack" role="group" aria-label={L("אישור הייבוא", "Confirm the import")}>
          <p dir="auto"><strong>{L(`לשמור ${chosen.length} הוקים כתוסף ״claude-settings-hooks״?`, `Save ${chosen.length} hooks as the plugin “claude-settings-hooks”?`)}</strong></p>
          <ul className="small">{chosen.map((h) => <li key={h.id} dir="ltr">{h.event}{h.matcher ? ` · ${h.matcher}` : ""}</li>)}</ul>
          <p className="muted small" dir="auto">{L("הם לא ירוצו עד שתאשרו את הפקודות המדויקות בעמוד החיבורים.", "They will not run until you approve these exact commands on Connections.")}</p>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
      {rows && rows.length > 0 && (
        <div className="row claude-import-bar">
          {!confirm
            ? <button type="button" className="primary" disabled={!picked.size || busy} onClick={() => setConfirm(true)}>{L(`סקירה ושמירה (${picked.size})`, `Review and save (${picked.size})`)}</button>
            : <>
                <Button variant="primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? L("שומר…", "Saving…") : L("אישור ושמירה", "Confirm and save")}</Button>
                <Button type="button" disabled={busy} onClick={() => setConfirm(false)}>{L("ביטול", "Cancel")}</Button>
              </>}
        </div>
      )}
    </Card>
  );
}

/**
 * "Import from Claude": one checklist of what Claude Desktop and Claude Code left on this PC (connectors, extensions,
 * plugins and marketplaces, skills, commands, sub-agents); tick what to bring, and each item gets a result with its reason. Nothing is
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
          <Card as="section" variant="card" key={kind} className="stack">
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
          </Card>
        );
      })}
      {!remote && <SettingsHooks />}
      {error && <p className="error small" role="alert">{error}</p>}
      {Object.keys(results).length > 0 && <p className="small" role="status">{L(`${counts.works ?? 0} עובדים · ${counts.partly ?? 0} חלקית · ${counts.not ?? 0} לא יובאו`, `${counts.works ?? 0} work · ${counts.partly ?? 0} partly · ${counts.not ?? 0} not imported`)}</p>}
      {!remote && (items?.length ?? 0) > 0 && (
        <div className="row claude-import-bar">
          <button type="button" className="primary" disabled={!picked.size || busy} onClick={() => void run()}>{busy ? L("מייבא…", "Importing…") : L(`ייבוא ${picked.size}`, `Import ${picked.size}`)}</button>
          <Button type="button" disabled={busy} onClick={() => setPicked(new Set((items ?? []).filter((i) => !i.have).map((i) => i.id)))}>{L("בחירת החדשים", "Select the new ones")}</Button>
          <Button type="button" disabled={busy} onClick={() => setPicked(new Set())}>{L("ניקוי", "Clear")}</Button>
        </div>
      )}
    </div>
  );
}
