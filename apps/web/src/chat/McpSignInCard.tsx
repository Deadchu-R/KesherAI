import { useEffect, useState } from "react";
import { copyText } from "../clipboard";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { signInConnector } from "./ConnectorSignInCard";
import { scopeHint, scopesFromSignInUrl, scopesOf, signInDone, type ConnectorLike } from "./connector-sign-in";
import "./mcp-sign-in-card.page.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Props of {@link McpSignInCard}. */
export interface McpSignInCardProps {
  /** The connector (from `/api/mcp`; the parent refreshes it, so the card sees the sign-in finish). */
  server: ConnectorLike;
  /** On the phone or another screen: the sign-in opens in KesherAI's browser on the PC (the answer stays on the PC). */
  remote: boolean;
  /** "Not now" (the chat hides the card for this session); no button without it. */
  onHide?: () => void;
  /** Called when a sign-in started (the chat keeps the card to show it finish). */
  onStart?: () => void;
  /** Called once when the sign-in finished (the waiting tool call goes on by itself). */
  onDone?: () => void;
  /** Settings: no connector name in the text (the row already shows it). */
  inRow?: boolean;
}

/**
 * One connector's sign-in, for the chat (ConnectorSignInCard) and Settings → Connectors (McpSection):
 * - scope preview: what the service is asked for (the step-up scopes, or the scopes read from the consent page's
 *   address once it is known), each with a plain word when it is a common one;
 * - "Sign in" opens the consent page in the system browser (or KesherAI's built-in browser with the toggle; from the
 *   phone, in the PC's browser), then "Copy the link" in case no browser opened;
 * - step-up: a signed-in connector whose tool needed more access asks again only for the scopes it named;
 * - when the sign-in finishes, a waiting tool call goes on by itself (core mcp.ts callAfterSignIn) and the card says so.
 *
 * @param props - See {@link McpSignInCardProps}.
 */
export function McpSignInCard({ server, remote, onHide, onStart, onDone, inRow }: McpSignInCardProps) {
  const [started, setStarted] = useState(false);
  const [url, setUrl] = useState<string>();
  const [builtIn, setBuiltIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const done = started && signInDone(server.status);
  useEffect(() => {
    // Once per finish: only `done` is a dependency, so a new parent function each render does not call it again.
    if (done) onDone?.();
  }, [done]);
  const he = getLocale() === "he";
  const stepUp = server.status.needsScope !== undefined;
  const scopes = stepUp ? scopesOf(server.status.needsScope) : url ? scopesFromSignInUrl(url) : [];
  const start = async () => {
    setBusy(true);
    const r = await signInConnector(server.id, remote || builtIn);
    setBusy(false);
    if (!r) return;
    setStarted(true);
    setUrl(r.url);
    onStart?.();
  };
  const name = inRow ? null : <><strong>{server.name}</strong> — </>;
  if (done) {
    return (
      <div className="connector-signin mcp-signin-card done" role="status">
        <span className="connector-signin-text" dir="auto">
          ✅ {name}{L("מחובר. בקשה שחיכתה ממשיכה לבד.", "signed in. A waiting request goes on by itself.")}
        </span>
        {onHide && <span className="connector-signin-actions"><button type="button" dir="auto" onClick={onHide}>{L("סגור", "Close")}</button></span>}
      </div>
    );
  }
  return (
    <div className="connector-signin mcp-signin-card" role="status">
      <span className="connector-signin-text" dir="auto">
        🔑 {name}{stepUp
          ? L("כלי ביקש יותר הרשאות. התחברו שוב כדי לאשר רק אותן; הבקשה תמשיך לבד.", "a tool needs more access. Sign in again to allow just that; the request then goes on by itself.")
          : started
            ? L("מחכה שתסיימו להתחבר בדפדפן…", "waiting for you to finish signing in in the browser…")
            : remote ? L("צריך להתחבר. ההתחברות נעשית במחשב.", "needs a sign-in. Signing in happens on the PC.") : L("צריך להתחבר כדי שהכלים שלו יעבדו בצ׳אט. בקשה שמחכה תמשיך לבד.", "needs a sign-in for its tools to work in the chat. A waiting request then goes on by itself.")}
      </span>
      {scopes.length > 0 && (
        <span className="mcp-signin-scopes" aria-label={L("ההרשאות שיתבקשו", "Access it asks for")}>
          <span className="muted small" dir="auto">{L("יתבקש:", "Asks for:")}</span>
          {scopes.map((sc) => {
            const hint = scopeHint(sc, he);
            return <span key={sc} className="pill mcp-signin-scope" title={sc}><span className="mono" dir="ltr">{sc}</span>{hint && <span className="muted"> · {hint}</span>}</span>;
          })}
        </span>
      )}
      <span className="connector-signin-actions">
        {remote ? (
          <button type="button" className="primary" dir="auto" disabled={busy} onClick={() => void start()}>{L("פתח את הדפדפן של המחשב", "Open the PC's browser")}</button>
        ) : (
          <>
            <button type="button" className="primary" dir="auto" disabled={busy} onClick={() => void start()}>{started ? L("פתח שוב", "Open again") : stepUp ? L("התחבר שוב", "Sign in again") : L("התחבר", "Sign in")}</button>
            {url && <button type="button" dir="auto" title={L("אם הדפדפן לא נפתח: הדביקו את הקישור בדפדפן במחשב הזה", "If no browser opened: paste the link into a browser on this computer")} onClick={() => void copyText(url).then((ok) => ok && toast(L("הקישור הועתק. הדביקו אותו בדפדפן במחשב הזה.", "Link copied. Paste it into a browser on this computer.")))}>{L("העתק את הקישור", "Copy the link")}</button>}
            {!started && (
              <label className="row small" title={L("במקום דפדפן החוץ של המחשב — בתוך הדפדפן הפנימי של KesherAI", "Instead of the PC's external browser — inside KesherAI's built-in browser")}>
                <input type="checkbox" checked={builtIn} onChange={(e) => setBuiltIn(e.target.checked)} />
                {L("בדפדפן הפנימי של KesherAI", "In KesherAI's built-in browser")}
              </label>
            )}
          </>
        )}
        {onHide && <button type="button" dir="auto" onClick={onHide}>{L("לא עכשיו", "Not now")}</button>}
      </span>
    </div>
  );
}
