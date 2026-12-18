import { useEffect, useState } from "react";
import { CONNECTOR_PERMISSIONS, starterPrompts, type ConnectorPermission } from "@kesher/shared";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The parts of a configured connector (GET /api/mcp) the sheet shows. */
export interface SheetServer {
  id: string; name: string; transport: "stdio" | "http"; command?: string; args?: string[]; url?: string;
  env?: Record<string, string>; headers?: Record<string, string>; enabled: boolean; disabledTools?: string[];
  permission?: ConnectorPermission; signedIn: boolean; oauth?: { clientId: string; scope?: string };
  status: { state: string; error?: string; tools: Array<{ name: string; description?: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string } }> };
}

/** The four tiers' names and one-line meaning. */
const TIERS: Record<ConnectorPermission, { icon: string; he: string; en: string; heAbout: string; enAbout: string }> = {
  ask: { icon: "✋", he: "תמיד לשאול", en: "Always ask", heAbout: "כל קריאה מחכה לאישור שלכם.", enAbout: "Every call waits for your OK." },
  read: { icon: "👁", he: "קריאה בלבד", en: "Read only", heAbout: "כלים שרק קוראים רצים; כלים שמשנים חסומים.", enAbout: "Tools that only read run; tools that change things are blocked." },
  "low-risk": { icon: "🟢", he: "סיכון נמוך", en: "Low-risk", heAbout: "קריאה ושינויים רגילים רצים; מחיקה ודריסה שואלות.", enAbout: "Reads and ordinary changes run; deleting or overwriting asks." },
  auto: { icon: "⚡", he: "אוטומטי", en: "Auto", heAbout: "כל הכלים רצים בלי לשאול.", enAbout: "Every tool runs without asking." },
};

/** Config fields the Advanced JSON drawer edits (status and sign-in facts are the server's, not the user's). */
function configOf(s: SheetServer): Record<string, unknown> {
  const { id, name, transport, command, args, url, env, headers, enabled, disabledTools, permission, oauth } = s;
  return { id, name, transport, ...(transport === "http" ? { url, headers } : { command, args, env }), enabled, ...(disabledTools?.length ? { disabledTools } : {}), ...(permission ? { permission } : {}), ...(oauth ? { oauth } : {}) };
}

/**
 * One connector's detail sheet (research r-20261215-87, Claude's connectors page): a slide-over on the computer and a
 * bottom sheet on the phone, with clickable starter prompts, the included tools, the four permission tiers, sign-in
 * and keys, and the raw JSON tucked in a closed drawer. Everything acts through its own API call (no chat turn).
 *
 * @param props - The connector, whether this is the phone, and the actions (save, sign in, sign out, close).
 */
export function ConnectorDetailSheet({ server: s, remote, onSave, onSignIn, onSignOut, onClose }: {
  server: SheetServer; remote: boolean;
  onSave: (next: SheetServer) => Promise<void>; onSignIn: () => void; onSignOut: () => void; onClose: () => void;
}) {
  const he = getLocale() === "he";
  const live = JSON.stringify(configOf(s), null, 2);
  const [json, setJson] = useState(live);
  const [edited, setEdited] = useState(false);
  const [jsonError, setJsonError] = useState("");
  // Follows changes made above (tier, tools) until the user starts typing in the drawer.
  useEffect(() => { if (!edited) setJson(live); }, [live, edited]);
  const [keys, setKeys] = useState<Record<string, string>>({});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const prompts = starterPrompts(s.name, s.status.tools, he);
  const secrets = s.transport === "http" ? s.headers ?? {} : s.env ?? {};
  const secretField = s.transport === "http" ? "headers" : "env";
  const ask = (p: string) => { location.hash = `#/?ask=${encodeURIComponent(p)}`; onClose(); };
  const saveJson = async () => {
    try {
      const next = JSON.parse(json) as Partial<SheetServer>;
      if (!next || typeof next !== "object" || Array.isArray(next)) throw new Error(L("צריך אובייקט JSON.", "It must be a JSON object."));
      setJsonError("");
      await onSave({ ...s, ...next, id: s.id });
      setEdited(false);
    } catch (e) {
      setJsonError((e as Error).message);
    }
  };
  const saveKeys = async () => {
    await onSave({ ...s, [secretField]: { ...secrets, ...keys } });
    setKeys({});
  };

  return (
    <div className="connector-sheet-wrap" role="presentation" onClick={onClose}>
      <aside className="connector-sheet card stack" role="dialog" aria-modal="true" aria-label={s.name} onClick={(e) => e.stopPropagation()}>
        <div className="row connector-sheet-head">
          <strong className="grow" dir="auto">🔌 {s.name}</strong>
          <span className="pill">{s.status.state}</span>
          <button type="button" className="ghost" style={{ minHeight: 44 }} aria-label={L("סגור", "Close")} title={L("סגור", "Close")} onClick={onClose}>✕</button>
        </div>
        {s.status.error && <p className="error small" dir="auto">{s.status.error}</p>}

        <section className="stack" aria-label={L("רעיונות להתחלה", "Starter prompts")}>
          <h3 className="small">{L("נסו לבקש", "Try asking")}</h3>
          <div className="row connector-chips">
            {prompts.map((p) => <button key={p} type="button" className="connector-chip" dir="auto" onClick={() => ask(p)}>{p}</button>)}
          </div>
        </section>

        <details className="connector-tools-acc">
          <summary>{L(`כלים כלולים (${s.status.tools.length})`, `Included tools (${s.status.tools.length})`)}</summary>
          {s.status.tools.length === 0 ? <p className="muted small">{L("המחבר עוד לא מחובר, אז הכלים שלו לא ידועים.", "The connector is not connected yet, so its tools are not known.")}</p> : (
            <ul className="mcp-tools">
              {s.status.tools.map((tool) => {
                const off = s.disabledTools?.includes(tool.name);
                return (
                  <li key={tool.name}>
                    <label className="row">
                      <input type="checkbox" checked={!off} onChange={() => void onSave({ ...s, disabledTools: off ? (s.disabledTools ?? []).filter((x) => x !== tool.name) : [...(s.disabledTools ?? []), tool.name] })} />
                      <span className="mono">{tool.annotations?.title ?? tool.name}</span>
                      {tool.annotations?.readOnlyHint && <span className="pill">{L("קריאה בלבד", "read-only")}</span>}
                      {tool.annotations?.destructiveHint && <span className="pill warn">{L("עלול למחוק", "may delete")}</span>}
                    </label>
                    {tool.description && <p className="muted small" dir="auto">{tool.description.slice(0, 200)}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </details>

        <fieldset className="stack connector-tiers">
          <legend className="small">{L("הרשאות", "Permissions")}</legend>
          {CONNECTOR_PERMISSIONS.map((p) => (
            <label key={p} className={`row connector-tier${s.permission === p ? " on" : ""}`}>
              <input type="radio" name={`perm-${s.id}`} checked={s.permission === p} onChange={() => void onSave({ ...s, permission: p })} />
              <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                <strong>{TIERS[p].icon} {he ? he$(TIERS[p].he) : TIERS[p].en}</strong>
                <span className="muted small" dir="auto">{he ? he$(TIERS[p].heAbout) : TIERS[p].enAbout}</span>
              </span>
            </label>
          ))}
          {!s.permission && <span className="muted small">{L("לא נבחר: כלים שרק קוראים רצים, והשאר לפי מצב הצ'אט.", "Not set: read-only tools run, the rest follow the chat's mode.")}</span>}
        </fieldset>

        <section className="stack" aria-label={L("חיבור", "Setup")}>
          <h3 className="small">{L("חיבור ומפתחות", "Sign-in and keys")}</h3>
          {s.transport === "http" && (
            <div className="row wrap">
              <span className="grow small">{s.signedIn ? L("✓ מחוברים (OAuth)", "✓ Signed in (OAuth)") : L("לא מחוברים", "Not signed in")}</span>
              {s.signedIn
                ? <button type="button" style={{ minHeight: 44 }} onClick={onSignOut}>{L("התנתקות", "Sign out")}</button>
                : <button type="button" className="primary" style={{ minHeight: 44 }} onClick={onSignIn}>{remote ? L("התחברות (בדפדפן של המחשב)", "Sign in (in the computer's browser)") : L("התחברות", "Sign in")}</button>}
            </div>
          )}
          {Object.keys(secrets).length > 0 ? (
            <div className="stack" style={{ gap: 6 }}>
              <span className="muted small">{L("המפתחות שמורים מוצפנים במחשב ולא מוצגים. אפשר להחליף אותם:", "Keys are kept sealed on the computer and never shown. You can replace them:")}</span>
              {Object.keys(secrets).map((k) => (
                <label key={k} className="stack small">
                  <span className="mono" dir="ltr">{k}</span>
                  <input type="password" autoComplete="off" dir="ltr" placeholder="••••" value={keys[k] ?? ""} onChange={(e) => setKeys({ ...keys, [k]: e.target.value })} />
                </label>
              ))}
              <div className="row"><button type="button" style={{ minHeight: 44 }} disabled={!Object.values(keys).some((v) => v.trim())} onClick={() => void saveKeys()}>{L("שמירת המפתחות", "Save keys")}</button></div>
            </div>
          ) : s.transport === "stdio" && <span className="muted small">{L("למחבר הזה אין מפתחות.", "This connector has no keys.")}</span>}
        </section>

        <details className="connector-json">
          <summary>{L("מתקדם: JSON", "Advanced: JSON")}</summary>
          <textarea className="mono" dir="ltr" rows={10} spellCheck={false} value={json} onChange={(e) => { setJson(e.target.value); setEdited(true); }} aria-label="JSON" />
          {jsonError && <p className="error small">{jsonError}</p>}
          <div className="row"><button type="button" style={{ minHeight: 44 }} onClick={() => void saveJson()}>{L("שמירת JSON", "Save JSON")}</button></div>
        </details>
      </aside>
    </div>
  );
}
