/**
 * "What you watched" on the Stremio page (design StremioHistory): her Stremio library (she signs in here; the password
 * goes only to Stremio and is not kept) and Trakt (Stremio's official integration sends what she watches there;
 * the device code, approved on trakt.tv). Both feed the taste the recommendations come from.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What /api/stremio says about the two connections (never a key or a token). */
export interface HistoryState {
  stremio: { email: string; synced: number | null; count: number; added: number } | null;
  trakt: { connected: boolean; waiting: boolean; hasApp: boolean; synced: number | null; count: number; added: number } | null;
}

const when = (t: number | null) => (t ? new Date(t).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" }) : "");
const done = (r: { added: number; total: number }) => toast(L(`נוספו ${r.added}, סה״כ ${r.total}`, `${r.added} added, ${r.total} in all`));

/**
 * The "What you watched" card.
 *
 * @param props.st - The connections' state.
 * @param props.onChange - Reloads the page's state.
 */
export function StremioHistory({ st, onChange }: { st: HistoryState; onChange: () => void }) {
  const [busy, setBusy] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  // The code waiting for her approval, and when it ends (from Trakt's expires_in), shown quietly under it.
  const [code, setCode] = useState<{ userCode: string; url: string; endsAt?: number } | null>(null);
  const [, tick] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(pageTimer.current); }, []);
  // Stremio's link sign-in (as its TV apps; works from the phone too): a code, she signs in on Stremio's own site
  // (email, Google or Facebook) and confirms it there; KesherAI asks every 3 seconds, for up to 10 minutes.
  const [link, setLink] = useState<{ code: string; link: string } | null>(null);
  const [withEmail, setWithEmail] = useState(false);
  // What she sees while it waits, and after: "waiting" (with when it last asked), "reading" (Stremio confirmed, her
  // library is being read), an error to act on, or the result.
  const [linkState, setLinkState] = useState<{ kind: "waiting"; at: number } | { kind: "reading" } | { kind: "error"; text: string } | null>(null);
  const [connected, setConnected] = useState<string>("");
  const check = (code: string, until: number) => {
    const slow = setTimeout(() => setLinkState({ kind: "reading" }), 1500);
    void api<{ waiting: boolean; added?: number; total?: number }>("/api/stremio/account/link", { method: "POST", body: { op: "check", code } }).then(
      (r) => {
        clearTimeout(slow);
        if (r.waiting) {
          setLinkState({ kind: "waiting", at: Date.now() });
          if (Date.now() < until) waitLink(code, until);
          else setLinkState({ kind: "error", text: L("לא זוהה אישור ב-10 הדקות האחרונות. קחו קוד חדש ונסו שוב.", "No approval was seen in 10 minutes. Get a new code and try again.") });
          return;
        }
        setLink(null);
        setLinkState(null);
        setConnected(L(`✓ התחברת ל-Stremio. נוספו ${r.added ?? 0} סרטים וסדרות (סה״כ ${r.total ?? 0}).`, `✓ Connected to Stremio. ${r.added ?? 0} films and series added (${r.total ?? 0} in all).`));
        done({ added: r.added ?? 0, total: r.total ?? 0 });
        onChange();
      },
      (e: Error) => {
        clearTimeout(slow);
        setLinkState({ kind: "error", text: e.message });
      },
    );
  };
  const waitLink = (code: string, until: number) => {
    clearTimeout(pageTimer.current);
    pageTimer.current = setTimeout(() => check(code, until), 3000);
  };
  // Back from Stremio's site (the phone paused the page while it was hidden): ask at once.
  useEffect(() => {
    if (!link) return;
    const back = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(pageTimer.current);
        check(link.code, Date.now() + 10 * 60_000);
      }
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [link]);
  /** A new code and Stremio's page for it (also "↻ New code" when the last one expired), then waits for her. */
  const startLink = () =>
    api<{ code: string; link: string }>("/api/stremio/account/link", { method: "POST", body: { op: "start" } }).then((r) => {
      setLink(r);
      setConnected("");
      setLinkState({ kind: "waiting", at: Date.now() });
      window.open(r.link, "_blank", "noopener");
      waitLink(r.code, Date.now() + 10 * 60_000);
    });
  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what);
    try {
      await f();
      onChange();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  // Asks Trakt every 5 seconds while the code is waiting for her approval.
  const wait = () => {
    timer.current = setTimeout(() => {
      void api<{ state: "wait" | "gone" | "connected"; added?: number; total?: number }>("/api/stremio/trakt/check", { method: "POST" }).then(
        (r) => {
          if (r.state === "wait") { tick((n) => n + 1); return wait(); }
          setCode(null);
          if (r.state === "connected") done({ added: r.added ?? 0, total: r.total ?? 0 });
          else toast(L("הקוד פג. אפשר להתחבר שוב.", "The code ended. Connect again."));
          onChange();
        },
        (e: Error) => {
          setCode(null);
          toast(e.message);
        },
      );
    }, 5000);
  };
  return (
    <Card as="section" variant="card" className="stack stremio-history">
      <strong>{L("מה ראית", "What you watched")}</strong>
      <p className="muted small">{L("KesherAI לוקח מכאן מה כבר ראית, כדי לא להמליץ עליו ולהבין את הטעם שלך.", "KesherAI takes what you already watched from here, so it is not recommended again and your taste is clearer.")}</p>

      <Card variant="card" className="stack stremio-conn">
        <div className="row wrap"><b className="grow">🎬 Stremio</b>{st.stremio && <span className="pill small" dir="ltr">✓ {st.stremio.email}</span>}</div>
        {connected && <p className="small stremio-ok" role="status" dir="auto">{connected}</p>}
        {st.stremio ? (
          <>
            <span className="muted small">{L(`${st.stremio.count} סרטים וסדרות שראית`, `${st.stremio.count} films and series watched`)}{st.stremio.synced ? ` · ${L("עודכן", "updated")} ${when(st.stremio.synced)}` : ""}</span>
            <div className="row wrap">
              <Button type="button" disabled={!!busy} onClick={() => void run("s-sync", () => api<{ added: number; total: number }>("/api/stremio/account/sync", { method: "POST" }).then(done))}>{busy === "s-sync" ? "…" : L("↻ עדכן", "↻ Update")}</Button>
              <Button type="button" className="ghost" disabled={!!busy} onClick={() => void run("s-out", () => api("/api/stremio/account", { method: "DELETE" }).then(() => undefined))}>{L("התנתק", "Sign out")}</Button>
            </div>
          </>
        ) : !withEmail ? (
          link ? (
            <Card variant="card" className="trakt-code stack" role="status">
              <span className="small">{L("פתח את הדף של Stremio, התחבר שם (גם עם Google או Facebook) ואשר את הקוד:", "Open Stremio's page, sign in there (Google or Facebook work too) and confirm the code:")}</span>
              <b className="trakt-user-code" dir="ltr">{link.code}</b>
              <a className="button primary" href={link.link} target="_blank" rel="noopener noreferrer" dir="ltr">{link.link.replace("https://", "")} ↗</a>
              {linkState?.kind === "reading" ? (
                <span className="small" role="status">{L("✓ Stremio אישר. קורא את מה שראית…", "✓ Stremio approved. Reading what you watched…")}</span>
              ) : linkState?.kind === "error" ? (
                <span className="error small" role="alert" dir="auto">{linkState.text}</span>
              ) : (
                <span className="muted small" role="status">{L("מחכה לאישור שלך באתר של Stremio… קשר בודק כל כמה שניות ויזהה את זה לבד. הקוד תקף כמה דקות; אם Stremio כותב שהוא פג, קחו קוד חדש.", "Waiting for your approval on Stremio's site… KesherAI checks every few seconds and notices by itself. The code lasts a few minutes; if Stremio says it expired, get a new one.")}</span>
              )}
              <div className="row wrap">
                <Button type="button" disabled={!!busy} onClick={() => void run("s-link", () => { clearTimeout(pageTimer.current); return startLink(); })}>{busy === "s-link" ? "…" : L("↻ קוד חדש", "↻ New code")}</Button>
                <Button type="button" className="ghost" onClick={() => { clearTimeout(pageTimer.current); setLink(null); }}>{L("ביטול", "Cancel")}</Button>
              </div>
            </Card>
          ) : (
            <div className="row wrap">
              <Button type="button" variant="primary" disabled={!!busy} onClick={() => void run("s-link", startLink)}>{L("התחבר דרך האתר של Stremio", "Sign in on Stremio's site")}</Button>
              <Button type="button" className="ghost small" onClick={() => setWithEmail(true)}>{L("או עם אימייל וסיסמה", "Or with email and password")}</Button>
            </div>
          )
        ) : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void run("s-in", () => api<{ added: number; total: number }>("/api/stremio/account", { method: "POST", body: { email, password } }).then((r) => { setPassword(""); done(r); })); }}>
            <div className="row wrap">
              <input type="email" autoComplete="username" dir="ltr" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={L("אימייל של Stremio", "Stremio email")} aria-label={L("אימייל של Stremio", "Stremio email")} />
              <input type="password" autoComplete="current-password" dir="ltr" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder={L("סיסמה", "Password")} aria-label={L("סיסמה של Stremio", "Stremio password")} />
              <Button type="submit" variant="primary" disabled={!!busy}>{busy === "s-in" ? "…" : L("התחבר", "Sign in")}</Button>
            </div>
            <span className="muted small">{L("הסיסמה עוברת רק ל-Stremio ולא נשמרת. נשמר רק מפתח כניסה, ו\"התנתק\" מבטל אותו.", "The password goes only to Stremio and is not kept: only a session key is, and \"Sign out\" ends it.")}</span>
          </form>
        )}
      </Card>

      <Card variant="card" className="stack stremio-conn">
        <div className="row wrap"><b className="grow">📺 Trakt</b>{st.trakt?.connected && <span className="pill small">✓ {L("מחובר", "Connected")}</span>}</div>
        {st.trakt?.connected ? (
          <>
            <span className="muted small">{L(`${st.trakt.count} סרטים וסדרות`, `${st.trakt.count} films and shows`)}{st.trakt.synced ? ` · ${L("עודכן", "updated")} ${when(st.trakt.synced)}` : ""}</span>
            <div className="row wrap">
              <Button type="button" disabled={!!busy} onClick={() => void run("t-sync", () => api<{ added: number; total: number }>("/api/stremio/trakt/sync", { method: "POST" }).then(done))}>{busy === "t-sync" ? "…" : L("↻ עדכן", "↻ Update")}</Button>
              <Button type="button" className="ghost" disabled={!!busy} onClick={() => void run("t-out", () => api("/api/stremio/trakt", { method: "DELETE" }).then(() => undefined))}>{L("התנתק", "Disconnect")}</Button>
            </div>
          </>
        ) : code ? (
          <Card variant="card" className="trakt-code" role="status">
            <span className="small">{L("היכנס ל-", "Go to ")}<a href={code.url} target="_blank" rel="noreferrer" dir="ltr">{code.url.replace(/^https:\/\//, "")}</a>{L(" והקלד:", " and type:")}</span>
            <b className="trakt-user-code" dir="ltr">{code.userCode}</b>
            <span className="muted small">{L("מחכה לאישור…", "Waiting for approval…")}</span>
            {code.endsAt && <span className="muted small">{((m) => L(`נותרו ${m} דקות`, `${m} minutes left`))(Math.max(0, Math.ceil((code.endsAt - Date.now()) / 60_000)))}</span>}
          </Card>
        ) : (
          <>
            <span className="muted small">{L("ב-Stremio: הגדרות ← Trakt ← התחבר. כאן: אפליקציה ב-trakt.tv/oauth/applications (פעם אחת, Redirect URI: urn:ietf:wg:oauth:2.0:oob).", "In Stremio: Settings → Trakt → connect. Here: an app at trakt.tv/oauth/applications (once; Redirect URI: urn:ietf:wg:oauth:2.0:oob).")}</span>
            <div className="row wrap">
              {!st.trakt?.hasApp && <input dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Client ID" aria-label="Trakt Client ID" />}
              {!st.trakt?.hasApp && <input dir="ltr" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Client Secret" aria-label="Trakt Client Secret" />}
              <Button type="button" variant="primary" disabled={!!busy || (!st.trakt?.hasApp && (!clientId.trim() || !secret.trim()))} onClick={() => void run("t-in", () => api<{ userCode: string; url: string; expiresIn?: number }>("/api/stremio/trakt", { method: "POST", body: st.trakt?.hasApp ? {} : { clientId, clientSecret: secret } }).then((r) => { setCode({ userCode: r.userCode, url: r.url, ...(r.expiresIn ? { endsAt: Date.now() + r.expiresIn * 1000 } : {}) }); setSecret(""); wait(); }))}>{busy === "t-in" ? "…" : L("התחבר", "Connect")}</Button>
            </div>
          </>
        )}
      </Card>
    </Card>
  );
}
