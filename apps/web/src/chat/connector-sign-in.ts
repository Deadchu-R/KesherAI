/**
 * Connector sign-in, the logic only (no React, no network), so it is tested on its own. Used by the sign-in card in the
 * chat (ConnectorSignInCard.tsx) and the connectors list (McpSection.tsx).
 *
 * The browser's answer goes to a listener on the PC (core mcp-oauth.ts), so the consent page must open on the PC:
 * - on the PC: the system browser opens it;
 * - on the phone or another screen (remote): "Sign in at the PC", or "Open the PC's browser", which opens the page in
 *   KesherAI's own browser on the PC and shows it on the phone to drive (#/browser). Tokens never reach the phone.
 */

/** What the server says about a connector's sign-in (core McpSignInInfo): never a token. */
export interface SignInInfo {
  issuer?: string;
  account?: string;
  expiresAt?: number;
  canRefresh: boolean;
  since?: number;
}

/** The part of a connector the card needs. */
export interface ConnectorLike {
  id: string;
  name: string;
  enabled: boolean;
  transport: "stdio" | "http";
  /** `needsScope`: signed in, but a tool needed more access (step-up): sign in again for these scopes. */
  status: { state: string; needsScope?: string };
}

/**
 * The connectors the chat's sign-in card asks about: on, online, waiting for a sign-in (or for more access), and not
 * put aside this session.
 *
 * @param servers - The connectors list.
 * @param dismissed - Ids the user closed the card for.
 */
export function needingSignIn<T extends ConnectorLike>(servers: readonly T[], dismissed: ReadonlySet<string>): T[] {
  return servers.filter((s) => s.enabled && s.transport === "http" && (s.status.state === "needs-sign-in" || s.status.needsScope !== undefined) && !dismissed.has(s.id));
}

/**
 * Splits an OAuth scope string ("tools admin offline_access") into its scopes, without repeats or empty parts.
 *
 * @param scope - The space-separated scopes, or undefined.
 */
export function scopesOf(scope: string | undefined): string[] {
  return [...new Set((scope ?? "").split(/\s+/).filter(Boolean))].slice(0, 30);
}

/**
 * The scopes a sign-in page will ask for, read from its address (`scope=` of the authorize URL), for the preview.
 *
 * @param url - The consent page's address from `/api/mcp/servers/:id/sign-in`.
 */
export function scopesFromSignInUrl(url: string): string[] {
  try {
    return scopesOf(new URL(url).searchParams.get("scope") ?? undefined);
  } catch {
    return [];
  }
}

/**
 * A short, plain word for a common scope (the preview shows the raw scope too, so an unknown one stays honest).
 *
 * @param scope - One scope, e.g. "offline_access", "repo:read", "admin".
 * @param he - Hebrew.
 * @returns The plain word, or undefined when the scope is not a common one.
 */
export function scopeHint(scope: string, he: boolean): string | undefined {
  const s = scope.toLowerCase();
  if (s === "offline_access") return he ? "להישאר מחובר" : "stay signed in";
  if (s === "openid" || s === "profile" || s === "email") return he ? "מי אתה" : "who you are";
  if (/(^|[:._/-])(admin|manage|owner)($|[:._/-])/.test(s)) return he ? "ניהול מלא" : "full control";
  if (/(^|[:._/-])(write|edit|create|delete)($|[:._/-])/.test(s)) return he ? "לשנות" : "change things";
  if (/(^|[:._/-])(read|view|list)($|[:._/-])/.test(s)) return he ? "לקרוא" : "read";
  return undefined;
}

/**
 * Whether a connector is signed in with every scope its tools asked for (a waiting tool call then goes on by itself:
 * core mcp.ts callAfterSignIn).
 *
 * @param status - The connector's status from `/api/mcp`.
 */
export function signInDone(status: { state: string; needsScope?: string }): boolean {
  return status.state === "ready" && status.needsScope === undefined;
}

/**
 * The "asleep" badge of a packaged program (.mcpb / plugin server, core mcp.ts lazy start): its tools are offered from
 * the last start and the first call wakes it; it stops again after 10 minutes idle. Only a ready server can be asleep.
 *
 * @param status - The server's status from `/api/mcp`.
 * @param he - Hebrew.
 * @returns The badge's text and its hover/reader hint, or undefined when it is not asleep.
 */
export function asleepBadge(status: { state: string; asleep?: boolean }, he: boolean): { text: string; hint: string } | undefined {
  if (status.state !== "ready" || status.asleep !== true) return undefined;
  return he
    ? { text: "ישן", hint: "התוכנה לא רצה עכשיו. הכלים מוצעים כרגיל, והיא תתעורר בשימוש הראשון ותיעצר שוב אחרי 10 דקות בלי שימוש." }
    : { text: "asleep", hint: "The program is not running now. Its tools are offered as usual; it wakes on the first call and stops again after 10 idle minutes." };
}

/**
 * The status line under a signed-in connector: who, where, and until when.
 *
 * @param info - The sign-in.
 * @param he - Hebrew.
 * @param now - The time now (tests).
 * @returns e.g. "Signed in as Dana · mcp.notion.com · renews by itself".
 */
export function signInLine(info: SignInInfo, he: boolean, now = Date.now()): string {
  const who = info.account ? (he ? `מחובר בתור ${info.account}` : `Signed in as ${info.account}`) : he ? "מחובר" : "Signed in";
  const parts = [who];
  if (info.issuer) parts.push(info.issuer);
  if (info.canRefresh) parts.push(he ? "מתחדש לבד" : "renews by itself");
  else if (info.expiresAt) {
    const mins = Math.round((info.expiresAt - now) / 60_000);
    parts.push(mins <= 0 ? (he ? "פג תוקף — התחבר שוב" : "expired — sign in again") : mins < 120 ? (he ? `בתוקף עוד ${mins} דק׳` : `valid for ${mins} min`) : he ? `בתוקף עד ${new Date(info.expiresAt).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}` : `valid until ${new Date(info.expiresAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`);
  }
  return parts.join(" · ");
}

/**
 * Turns a name into a connector id (lowercase letters, digits and dashes, at most 30).
 *
 * @param name - The name the user typed, or the URL's host when there is no name.
 */
export function connectorId(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "connector";
}

/**
 * Checks an "Add a connector by URL" address: https (http only for this computer), no user name or password.
 *
 * @param url - What the user typed.
 * @returns The address, or an error key: "empty", "bad" or "insecure".
 */
export function checkConnectorUrl(url: string): { url: string } | { error: "empty" | "bad" | "insecure" } {
  const v = url.trim();
  if (!v) return { error: "empty" };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return { error: "bad" };
  }
  if (u.username || u.password || !/^https?:$/.test(u.protocol)) return { error: "bad" };
  if (u.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return { error: "insecure" };
  return { url: u.href };
}
