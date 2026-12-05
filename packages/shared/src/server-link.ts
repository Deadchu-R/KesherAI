/**
 * Which "server" a link may point the phone app at. The `kesherai://connect?server=<link>` deep link can be opened by
 * ANY app on the phone, and the server link carries the pairing token, so a link is never followed silently: it must
 * pass {@link parseServerLink} and then the person confirms the host on a card ({@link SERVER_LINK_TEXT}).
 *
 * Accepted: `https` to any host, and `http` only to a private address (home network, Tailscale, loopback, `.local`).
 * Refused: other schemes (`javascript:`, `data:`, `file:`…), user names or passwords in the address
 * (`https://good.com@evil.com`), look-alike hosts (non-ASCII or punycode `xn--` names), `http` to a public host.
 * Shared by the interface (apps/web main.tsx) and the Android launcher (bundled into www/vendor/path.js).
 */

/** Why a link was refused. */
export type ServerLinkProblem = "bad" | "scheme" | "userinfo" | "lookalike" | "http-public";

/** The answer of {@link parseServerLink}. */
export type ServerLinkResult =
  | { ok: true; /** The normalised link to connect to. */ server: string; /** What the card shows: host and port. */ host: string; scheme: "https" | "http" }
  | { ok: false; reason: ServerLinkProblem };

/** @returns True for an IPv4 literal on a private, link-local, loopback or Tailscale (100.64/10) range. */
function privateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/** @returns True for a host that is only reachable on this computer or the home network. */
function privateHost(hostname: string): boolean {
  if (hostname === "localhost" || hostname.endsWith(".local") || privateIPv4(hostname)) return true;
  // IPv6: loopback, unique local (fc00::/7) and link-local (fe80::/10); the URL parser keeps the brackets.
  return /^\[(::1|f[cd][0-9a-f]{2}:[0-9a-f:]*|fe[89ab][0-9a-f]:[0-9a-f:]*)\]$/.test(hostname);
}

/**
 * Checks a server link (untrusted: from a deep link, the address bar or a scanned code).
 *
 * @param raw - The link, e.g. `https://pc.example.ts.net/?token=…` or `http://192.168.1.20:7420/?token=…`.
 * @returns The normalised link and the host to show, or why it is refused.
 */
export function parseServerLink(raw: unknown): ServerLinkResult {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000 || /[\s\\]/.test(raw) || [...raw].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return { ok: false, reason: "bad" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "bad" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "scheme" };
  // `@` before the first slash of the address is a user name: the host the person reads is not the host that is used.
  if (u.username || u.password || /^[a-z]+:\/\/[^/?#]*@/i.test(raw)) return { ok: false, reason: "userinfo" };
  // A name with a non-ASCII letter is turned into `xn--…` by the parser; look-alikes of a real host are refused either way.
  if (!/^[\x21-\x7e]+$/.test(u.hostname) || u.hostname.split(".").some((label) => label.startsWith("xn--"))) return { ok: false, reason: "lookalike" };
  if (u.protocol === "http:" && !privateHost(u.hostname)) return { ok: false, reason: "http-public" };
  return { ok: true, server: u.href, host: u.host, scheme: u.protocol === "https:" ? "https" : "http" };
}

/**
 * The server inside a `kesherai://connect?server=<link>` deep link, checked.
 *
 * @param link - The deep link as the app received it.
 * @returns The checked server, or why not (`bad` also covers "not a KesherAI link").
 */
export function serverFromDeepLink(link: unknown): ServerLinkResult {
  if (typeof link !== "string") return { ok: false, reason: "bad" };
  try {
    const u = new URL(link);
    if (u.protocol !== "kesherai:") return { ok: false, reason: "bad" };
    return parseServerLink(u.searchParams.get("server"));
  } catch {
    return { ok: false, reason: "bad" };
  }
}

/** The words of the confirmation card and of a refusal, Hebrew and English (`{host}` is replaced by the host). */
export const SERVER_LINK_TEXT = {
  title: { he: "להתחבר למחשב אחר?", en: "Connect to another computer?" },
  body: { he: "קישור מאפליקציה אחרת מבקש להחליף את המחשב של KesherAI בטלפון ל: {host}. התחברו רק אם זה המחשב שלכם.", en: "A link from another app asks to switch KesherAI on this phone to: {host}. Connect only if this is your own computer." },
  connect: { he: "התחברות", en: "Connect" },
  cancel: { he: "ביטול", en: "Cancel" },
  refused: { he: "הקישור נדחה: הוא לא כתובת בטוחה של מחשב (https או רשת ביתית).", en: "The link was refused: it is not a safe computer address (https or the home network)." },
} as const;

/**
 * The card's text with the host put in.
 *
 * @param which - `title`, `body`, `connect`, `cancel` or `refused`.
 * @param he - True for Hebrew.
 * @param host - The host to show in `body`.
 */
export function serverLinkText(which: keyof typeof SERVER_LINK_TEXT, he: boolean, host = ""): string {
  return SERVER_LINK_TEXT[which][he ? "he" : "en"].replace("{host}", host);
}
