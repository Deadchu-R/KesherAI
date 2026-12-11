import { useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { needingSignIn, signInDone, type ConnectorLike } from "./connector-sign-in";
import { McpSignInCard } from "./McpSignInCard";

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

/**
 * Starts a connector's sign-in from this screen.
 * - On the PC: the consent page opens in the system browser (or in KesherAI's built-in browser with the card's
 *   toggle); the PC takes the answer by itself.
 * - With `pcBrowser` (the card's toggle on the PC, or from the phone): the page opens in KesherAI's built-in browser
 *   (#/browser) instead of the external OS browser, and the phone shows it there to finish. The phone never gets the
 *   address or a token.
 *
 * @param id - The connector.
 * @param pcBrowser - Open the address in KesherAI's built-in browser profile instead of the external OS browser.
 * @returns The consent page's address (PC only, for the scope preview and "Copy the link") and whether a browser
 *   opened; undefined when the sign-in could not start (a toast says why).
 */
export async function signInConnector(id: string, pcBrowser = false): Promise<{ url?: string; opened: boolean } | undefined> {
  try {
    if (pcBrowser) {
      await api(`/api/mcp/servers/${encodeURIComponent(id)}/sign-in`, { method: "POST", body: { where: "pc-browser" } });
      location.hash = "#/browser";
      return { opened: true };
    }
    const { url } = await api<{ url: string }>(`/api/mcp/servers/${encodeURIComponent(id)}/sign-in`, { method: "POST" });
    // With "noopener" most browsers return null even when the tab opened, so a null only adds the copy fallback.
    const win = window.open(url, "_blank", "noopener,noreferrer");
    toast(L("דף ההתחברות נפתח בדפדפן. חזור לכאן כשתסיים.", "The sign-in page opened in your browser. Come back here when you're done."));
    return { url, opened: win !== null };
  } catch (e) {
    toast((e as Error).message);
    return undefined;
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
  /** Connectors whose sign-in started here: kept on screen to show "signed in, the request goes on". */
  const [watching, setWatching] = useState<ReadonlySet<string>>(new Set());
  const remote = isRemote();
  useEffect(() => {
    let alive = true;
    const load = () => void api<{ servers: ConnectorLike[] }>("/api/mcp").then((r) => alive && setServers(r.servers), () => undefined);
    load();
    // Not while the page is hidden (scan 29.11: a phone left on a chat asked the PC every 8 s over its link). Every
    // 2 s while a sign-in started here is open, so the card sees it finish soon.
    const t = setInterval(() => !document.hidden && load(), watching.size ? 2000 : 8000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [watching.size]);
  const waiting = needingSignIn(servers, dismissed);
  const shown = servers.filter((s) => !dismissed.has(s.id) && (watching.has(s.id) || waiting.includes(s)));
  if (!shown.length) return null;
  const hide = (id: string) => {
    const next = new Set(dismissed).add(id);
    setDismissed(next);
    try {
      sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
    } catch {
      /* private mode */
    }
  };
  const unwatch = (id: string) => setWatching((w) => {
    const next = new Set(w);
    next.delete(id);
    return next;
  });
  return (
    <div className="connector-signin-list">
      {shown.map((s) => (
        <McpSignInCard
          key={s.id}
          server={s}
          remote={remote}
          onStart={() => setWatching((w) => new Set(w).add(s.id))}
          // Signed in: the card says so for a few seconds, then goes (the waiting tool call goes on by itself).
          onDone={() => setTimeout(() => unwatch(s.id), 6000)}
          onHide={() => (signInDone(s.status) ? unwatch(s.id) : hide(s.id))}
        />
      ))}
    </div>
  );
}
