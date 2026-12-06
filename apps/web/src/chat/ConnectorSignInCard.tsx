import { useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { SHOW_BROWSER_EVENT } from "../open-in-browser";
import { needingSignIn, type ConnectorLike } from "./connector-sign-in";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Connectors whose card the user closed, for this session (shared by every chat). */
const DISMISSED_KEY = "kesher.connectorSignIn.dismissed";

function readDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** The remembered choice: finish the sign-in in KesherAI's own browser instead of the system one. */
const BUILT_IN_KEY = "kesher.connectorSignIn.builtIn";

function readBuiltIn(): boolean {
  try {
    return localStorage.getItem(BUILT_IN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Starts a connector's sign-in from this screen.
 * - On the PC: the consent page opens in the system browser; the PC takes the answer by itself.
 * - With `pcBrowser` (the card's toggle on the PC, or always on the phone): the page opens in KesherAI's own browser —
 *   its pane beside the chat on the PC, or #/browser elsewhere (the phone shows the PC's pane there) to finish there.
 *   The phone never gets the address or a token.
 *
 * @param id - The connector.
 * @param pcBrowser - Open the consent page in KesherAI's own browser instead of the system one.
 */
export async function signInConnector(id: string, pcBrowser = false): Promise<void> {
  try {
    if (pcBrowser) {
      await api(`/api/mcp/servers/${encodeURIComponent(id)}/sign-in`, { method: "POST", body: { where: "pc-browser" } });
      // On the PC in a chat the pane opens beside it; anywhere else it has its own page.
      if (!isRemote() && location.hash.startsWith("#/c/")) window.dispatchEvent(new Event(SHOW_BROWSER_EVENT));
      else location.hash = "#/browser";
      return;
    }
    const { url } = await api<{ url: string }>(`/api/mcp/servers/${encodeURIComponent(id)}/sign-in`, { method: "POST" });
    window.open(url, "_blank", "noopener,noreferrer");
    toast(L("דף ההתחברות נפתח בדפדפן. חזור לכאן כשתסיים.", "The sign-in page opened in your browser. Come back here when you're done."));
  } catch (e) {
    toast((e as Error).message);
  }
}

/**
 * The sign-in card in the chat (like Claude's "Connect" prompt): a connector that is on but needs a sign-in shows here
 * with "Sign in" (the PC) or "Sign in at the PC" / "Open the PC's browser" (the phone), and "Not now" (hidden for
 * this session). Its tools reach the chat by themselves once the sign-in is done.
 */
export function ConnectorSignInCard() {
  const [servers, setServers] = useState<ConnectorLike[]>([]);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [builtIn, setBuiltIn] = useState(readBuiltIn);
  const remote = isRemote();
  useEffect(() => {
    let alive = true;
    const load = () => void api<{ servers: ConnectorLike[] }>("/api/mcp").then((r) => alive && setServers(r.servers), () => undefined);
    load();
    // Not while the page is hidden (scan 29.11: a phone left on a chat asked the PC every 8 s over its link).
    const t = setInterval(() => !document.hidden && load(), 8000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const waiting = needingSignIn(servers, dismissed);
  if (!waiting.length) return null;
  const hide = (id: string) => {
    const next = new Set(dismissed).add(id);
    setDismissed(next);
    try {
      sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
    } catch {
      /* private mode */
    }
  };
  /** Remembers where the PC finishes the sign-in: the system browser, or KesherAI's own browser. */
  const pickBuiltIn = (on: boolean) => {
    setBuiltIn(on);
    try {
      localStorage.setItem(BUILT_IN_KEY, on ? "1" : "0");
    } catch {
      /* private mode: the choice lasts for this screen */
    }
  };
  return (
    <div className="connector-signin-list">
      {waiting.map((s) => (
        <div key={s.id} className="connector-signin" role="status">
          <span className="connector-signin-text" dir="auto">
            🔑 <strong>{s.name}</strong> — {s.status.needsScope !== undefined
              ? L(`כלי ביקש יותר הרשאות (${s.status.needsScope}). התחברו שוב כדי לאשר; הבקשה תמשיך לבד.`, `a tool needs more access (${s.status.needsScope}). Sign in again to allow it; the request then goes on by itself.`)
              : remote ? L("צריך להתחבר. ההתחברות נעשית במחשב.", "needs a sign-in. Signing in happens on the PC.") : L("צריך להתחבר כדי שהכלים שלו יעבדו בצ׳אט. בקשה שמחכה תמשיך לבד.", "needs a sign-in for its tools to work in the chat. A waiting request then goes on by itself.")}
          </span>
          <span className="connector-signin-actions">
            {remote ? (
              <button type="button" className="primary" dir="auto" onClick={() => void signInConnector(s.id, true)}>{L("פתח את הדפדפן של המחשב", "Open the PC's browser")}</button>
            ) : (
              <>
                <label className="row small" dir="auto">
                  <input type="checkbox" checked={builtIn} onChange={(e) => pickBuiltIn(e.target.checked)} />
                  {L("דרך הדפדפן של KesherAI", "Through KesherAI's browser")}
                </label>
                <button type="button" className="primary" dir="auto" onClick={() => void signInConnector(s.id, builtIn)}>{L("התחבר", "Sign in")}</button>
              </>
            )}
            <button type="button" dir="auto" onClick={() => hide(s.id)}>{L("לא עכשיו", "Not now")}</button>
          </span>
        </div>
      ))}
    </div>
  );
}
