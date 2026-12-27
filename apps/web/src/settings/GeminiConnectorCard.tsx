/**
 * The Gemini connector's card (docs/GEMINI_MCP.md): Gemini's research chats send their results to KesherAI through a
 * submit-only MCP address on the Kesher Cloud hub. Shows whether it is connected, the last submission, "Connect
 * Gemini" (a new address, shown once, to paste into Gemini › Connectors) and Revoke. In Settings › Kesher Cloud and in
 * the Gemini research reader's card (also the chat's side panel). Everything goes through the PC's API, so it works the
 * same from the phone in remote.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";
import { Button } from "../ui/Button.js";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const when = (ms?: number) => (ms ? new Date(ms).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "—");

/** The hub's view of the connector, or why it could not be asked. */
type HubStatus = { on: boolean; mine: boolean; createdAt?: number; lastAt?: number; submissions: number; trace?: TraceRow[] } | { error: string };

/** One of Gemini's last connection attempts as the hub traced it (apps/hub/src/gemini-trace.ts): shapes only. */
type TraceRow = Partial<Record<"step" | "method" | "path" | "error" | "reason" | "wwwAuth" | "redirect" | "auth" | "accept" | "contentType" | "mcpVersion" | "originHost" | "ua" | "rpc" | "tool" | "params" | "why", string>> & { at?: number; status?: number; session?: boolean };

/** The technical details of one attempt, in one line (left to right). */
function traceDetails(t: TraceRow): string {
  const parts = [
    t.rpc && `rpc=${t.rpc}${t.tool ? `(${t.tool})` : ""}`,
    t.params,
    t.auth && `auth=${t.auth}`,
    t.wwwAuth && `www-auth=${t.wwwAuth}`,
    t.redirect && `→ ${t.redirect}`,
    t.mcpVersion && `mcp-version=${t.mcpVersion}`,
    t.session && "session-id",
    t.accept && `accept=${t.accept}`,
    t.contentType && `type=${t.contentType}`,
    t.originHost && `origin=${t.originHost}`,
    t.ua && `ua=${t.ua}`,
    t.why && `(${t.why})`,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** Gemini's last connection attempts, newest first, folded by default (works the same on the phone). */
function TraceList({ rows }: { rows: TraceRow[] }) {
  const list = [...rows].reverse();
  return (
    <details className="gemini-trace">
      <summary className="muted small">{L("ניסיונות חיבור אחרונים", "Recent connection attempts")} ({rows.length})</summary>
      {list.length === 0 ? (
        <p className="small muted">{L("עוד לא נרשם ניסיון חיבור של Gemini.", "No Gemini connection attempt was recorded yet.")}</p>
      ) : (
        <ol className="gemini-trace-list small">
          {list.map((t, i) => {
            const bad = typeof t.status === "number" && (t.status < 200 || t.status >= 400);
            return (
              <li key={`${t.at ?? 0}-${i}`} dir="ltr">
                <div className="row wrap">
                  <bdi className="muted">{when(t.at)}</bdi>
                  <b>{t.step ?? "?"}</b>
                  <bdi>{t.method} {t.path}</bdi>
                  <b className={bad ? "danger" : ""}>{t.status ?? "?"}</b>
                  {typeof t.status === "number" && <span className={`chip-text${bad ? " danger" : ""}`}>{bad ? L("נדחה", "rejected") : L("תקין", "ok")}</span>}
                  {t.error && <bdi className="danger">{t.error}</bdi>}
                </div>
                {t.reason && <div><bdi>{t.reason}</bdi></div>}
                <div className="muted gemini-trace-details">{traceDetails(t)}</div>
              </li>
            );
          })}
        </ol>
      )}
      <p className="small muted">{L("רק צורת הבקשות נשמרת (בלי טוקנים, קודים, כתובת סודית או IP), 30 האחרונות.", "Only the requests' shape is kept (no tokens, codes, secret address or IP), the last 30.")}</p>
    </details>
  );
}

/** What `GET /api/gemini-connector` answers. */
interface ConnectorData {
  hub: HubStatus;
  saved: { lastAt: number; count: number; lastTitle: string } | null;
}

/** The one line to end every research prompt with (docs/GEMINI_RESEARCH_PROMPTS.md). */
export const SUBMIT_LINE = "When done, call the KesherAI connector tool kesher_submit_research with the title, the report, the sources and the tasks.";

/** @returns The card: status, the last submission, Connect Gemini (the address once) and Revoke. */
export function GeminiConnectorCard() {
  const [d, setD] = useState<ConnectorData | undefined>();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setD(await api<ConnectorData>("/api/gemini-connector"));
    } catch (e) {
      setD({ hub: { error: (e as Error).message }, saved: null });
    }
  }, []);
  useEffect(() => void load(), [load]);

  const act = async (action: "create" | "revoke") => {
    setBusy(true);
    try {
      const r = await api<{ url?: string }>("/api/gemini-connector", { method: "POST", body: { action } });
      setUrl(action === "create" ? (r.url ?? "") : "");
      await load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async (text: string) => {
    try {
      await clipboardWrite(text);
      toast(L("הועתק", "Copied"));
    } catch {
      toast(L("ההעתקה נחסמה: סמנו את הטקסט והעתיקו ידנית.", "Copying was blocked: select the text and copy it by hand."));
    }
  };

  if (!d) return null;
  const hub = d.hub;
  const off = "error" in hub;
  const on = !off && hub.on;
  const last = Math.max((!off && hub.lastAt) || 0, d.saved?.lastAt ?? 0) || undefined;
  const state = off ? L("לא זמין: ", "Not available: ") + hub.error : !on ? L("לא מחובר", "Not connected") : hub.mine ? L("מחובר", "Connected") : L("מחובר למחשב אחר", "Connected to another PC");

  return (
    <div className="stack gemini-connector" dir="auto">
      <h3>✦ {L("מחבר Gemini (שליחת מחקרים)", "Gemini connector (research inbox)")}</h3>
      <p className="small muted">{L("צ'אט מחקר ב-Gemini שולח את התוצאה ישר לקשר: דוח, מקורות ומשימות. גם עיצובי מסכים נשלחים כך לבדיקה. לכתובת יש רק שני כלי שליחה, kesher_submit_research ו-kesher_submit_design: היא לא יכולה לקרוא, להפעיל או לאשר כלום.", "A Gemini research chat sends its result straight to KesherAI: report, sources and tasks. Screen designs come the same way for review. The address has only two send tools, kesher_submit_research and kesher_submit_design: it cannot read, run or approve anything.")}</p>
      <div className="row wrap small" role="status">
        <span className={`dot ${on ? "on" : "off"}`} aria-hidden="true" />
        <b className={off ? "danger" : ""}><bdi>{state}</bdi></b>
        {on && <span className="muted">· {L("נשלחו", "Received")}: {Math.max(hub.submissions, d.saved?.count ?? 0)}</span>}
        {last && <span className="muted">· {L("אחרון", "Last")}: <bdi>{when(last)}</bdi></span>}
      </div>
      {d.saved?.lastTitle && <p className="small">{L("המחקר האחרון", "Latest research")}: <bdi>{d.saved.lastTitle}</bdi></p>}
      {url && (
        <div className="stack small gemini-connector-url">
          <b>{L("הכתובת להדבקה ב-Gemini (מוצגת פעם אחת):", "The address to paste into Gemini (shown once):")}</b>
          <div className="row">
            <input className="grow" readOnly dir="ltr" value={url} aria-label={L("כתובת המחבר", "Connector address")} onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" onClick={() => void copy(url)}>{L("העתק", "Copy")}</Button>
          </div>
          <span className="muted">{L("ב-Gemini: הגדרות › מחברים › \"התחברות לשרת MCP\" › הדביקו את הכתובת, בלי הגדרות נוספות. שמרו אותה כמו סיסמה; \"בטל\" עוצר אותה מיד.", "In Gemini: Settings › Connectors › \"Connect to an MCP server\" › paste the address, no additional settings. Keep it like a password; Revoke stops it at once.")}</span>
          <div className="row wrap">
            <span className="muted grow">{L("שורת הסיום לכל פרומפט מחקר:", "The last line of every research prompt:")}</span>
            <Button type="button" className="ghost small" onClick={() => void copy(SUBMIT_LINE)}>{L("העתק שורה", "Copy line")}</Button>
          </div>
        </div>
      )}
      {!off && hub.trace && <TraceList rows={hub.trace} />}
      <div className="row wrap">
        <Button type="button" variant={on ? "normal" : "primary"} disabled={busy || off} onClick={() => (!on || confirm(L("ליצור כתובת חדשה? הכתובת הקודמת תפסיק לעבוד, וצריך להדביק את החדשה ב-Gemini.", "Make a new address? The old one stops working and the new one must be pasted into Gemini."))) && void act("create")}>
          {on ? L("כתובת חדשה", "New address") : L("חבר את Gemini", "Connect Gemini")}
        </Button>
        {on && (
          <Button type="button" variant="danger" disabled={busy} onClick={() => confirm(L("לבטל את מחבר Gemini? Gemini לא יוכל לשלוח יותר מחקרים עד שתחברו מחדש.", "Revoke the Gemini connector? Gemini can no longer send research until you connect again.")) && void act("revoke")}>
            {L("בטל", "Revoke")}
          </Button>
        )}
      </div>
    </div>
  );
}
