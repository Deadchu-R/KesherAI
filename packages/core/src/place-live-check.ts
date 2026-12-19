/**
 * Live check of a place's opening hours and closures in KesherAI's own browser (r-20261214-70): before a trip stop or a
 * saved place is trusted, the agent opens a search for it and a few of the pages found, reads each, and this file turns
 * what the pages say into one answer (open, closed now, closed for a while, closed for good, or not known), with the
 * hours lines it saw and which pages said what. Pages are untrusted: only patterns are read from them (closure words,
 * "open now", day-and-time lines, schema.org `openingHours`), never instructions, and the answer says where each part
 * came from so the user can look.
 */
import type { AgentTool, ToolContext } from "@kesher/agent";

/** What one page says about the place. */
export interface HoursEvidence {
  /** The page's address. */
  url: string;
  /** A closure the page reports: for good, for a while, or none seen. */
  closure: "permanent" | "temporary" | null;
  /** "Open now" (true), "Closed now" (false), or not said (null). */
  openNow: boolean | null;
  /** Lines with a day and a time range (at most 14), as written. */
  hours: string[];
}

/** The answer over all pages. */
export interface LiveVerdict {
  status: "permanently_closed" | "temporarily_closed" | "closed_now" | "open_now" | "hours_found" | "unknown";
  /** How many pages agree with the status (0 when unknown). */
  agree: number;
  /** How many pages were read. */
  pages: number;
  /** Pages that disagree with the status (a closure one page reports and another does not): the user should look. */
  conflict: boolean;
  /** The hours lines from the page that had the most of them. */
  hours: string[];
  hoursFrom?: string;
}

const PERMANENT = /\b(permanently closed|closed permanently|closed for good|has closed for good|no longer open|out of business)\b|סגור לצמיתות|נסגר לצמיתות|נסגרה לצמיתות|הפסיק לפעול|הפסיקה לפעול/i;
const TEMPORARY = /\b(temporarily closed|closed temporarily|closed until (further notice|\w+)|closed for (renovation|renovations|the season|holidays?|maintenance))\b|סגור זמנית|סגור באופן זמני|סגור עד להודעה חדשה|סגור לשיפוצים|סגור בעונה/i;
const OPEN_NOW = /\b(open now|opened now|now open)\b|פתוח עכשיו|פתוח כעת/i;
const CLOSED_NOW = /\b(closed now|closed today|closes? soon)\b|סגור עכשיו|סגור כעת|סגור היום/i;
const DAY = /\b(mon(day)?|tue(s(day)?)?|wed(nesday)?|thu(rs(day)?)?|fri(day)?|sat(urday)?|sun(day)?|mo|tu|we|th|fr|sa|su|daily|every day)\b|יום [א-ו]׳?|ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|א׳|ב׳|ג׳|ד׳|ה׳|ו׳|כל יום/i;
const RANGE = /\b([01]?\d|2[0-3])[:.][0-5]\d\s*(am|pm)?\s*[-–—]\s*([01]?\d|2[0-3])[:.][0-5]\d\s*(am|pm)?\b|\b(1[0-2]|0?[1-9])\s*(am|pm)\s*[-–—]\s*(1[0-2]|0?[1-9])\s*(am|pm)\b|\b(open 24 hours|24 hours|24\/7)\b|פתוח 24 שעות/i;
const SCHEMA = /"openingHours"\s*:\s*(\[[^\]]{0,600}\]|"[^"]{0,200}")/gi;

/**
 * What one page's text says about opening hours and closures.
 *
 * @param text - The page's text (and any JSON-LD in it).
 * @param url - Its address.
 * @returns The evidence.
 */
export function hoursEvidence(text: string, url: string): HoursEvidence {
  const t = String(text ?? "").slice(0, 400_000);
  const closure = PERMANENT.test(t) ? "permanent" : TEMPORARY.test(t) ? "temporary" : null;
  const open = OPEN_NOW.test(t), shut = CLOSED_NOW.test(t);
  const hours: string[] = [];
  for (const m of t.matchAll(SCHEMA)) {
    try {
      const v = JSON.parse(m[1]!) as unknown;
      for (const s of Array.isArray(v) ? v : [v]) if (typeof s === "string" && s.trim() && hours.length < 14) hours.push(s.trim().slice(0, 80));
    } catch { /* not JSON: skipped */ }
  }
  for (const line of t.split(/\r?\n|(?<=[.;|])\s+/)) {
    if (hours.length >= 14) break;
    const l = line.replace(/\s+/g, " ").trim();
    if (l.length > 0 && l.length <= 120 && !/[{}<>]/.test(l) && DAY.test(l) && RANGE.test(l) && !hours.includes(l)) hours.push(l);
  }
  return { url, closure, openNow: open && !shut ? true : shut && !open ? false : null, hours };
}

/**
 * One answer from several pages: a closure for good wins over one for a while, which wins over "closed now" and "open
 * now"; hours alone give "hours_found". `conflict` is true when some pages report a closure and others report the
 * place open now (the user should look).
 *
 * @param ev - Each page's evidence.
 * @returns The verdict.
 */
export function liveVerdict(ev: readonly HoursEvidence[]): LiveVerdict {
  const count = (f: (e: HoursEvidence) => boolean) => ev.filter(f).length;
  const perm = count((e) => e.closure === "permanent"), temp = count((e) => e.closure === "temporary");
  const shut = count((e) => e.openNow === false), open = count((e) => e.openNow === true);
  const best = [...ev].sort((a, b) => b.hours.length - a.hours.length)[0];
  const hours = best?.hours.length ? best.hours : [];
  const base = { pages: ev.length, hours, ...(hours.length && best ? { hoursFrom: best.url } : {}) };
  if (perm) return { ...base, status: "permanently_closed", agree: perm, conflict: open > 0 };
  if (temp) return { ...base, status: "temporarily_closed", agree: temp, conflict: open > 0 };
  if (shut && shut >= open) return { ...base, status: "closed_now", agree: shut, conflict: open > 0 };
  if (open) return { ...base, status: "open_now", agree: open, conflict: shut > 0 };
  if (hours.length) return { ...base, status: "hours_found", agree: count((e) => e.hours.length > 0), conflict: false };
  return { ...base, status: "unknown", agree: 0, conflict: false };
}

const SEARCH_HOSTS = /(^|\.)(duckduckgo\.com|google\.[a-z.]+|bing\.com|yahoo\.com|w3\.org|schema\.org)$/i;

/**
 * The result pages of a search page (DuckDuckGo's HTML page: its `uddg=` links, or plain addresses), without the
 * search engine's own pages, one per site, at most `max`.
 *
 * @param text - The search page's text and links.
 * @param max - How many (default 3).
 * @returns http(s) addresses.
 */
export function searchResultLinks(text: string, max = 3): string[] {
  const found: string[] = [];
  const add = (raw: string) => {
    let u: URL;
    try { u = new URL(raw); } catch { return; }
    if (!/^https?:$/.test(u.protocol) || SEARCH_HOSTS.test(u.hostname)) return;
    if (found.some((f) => new URL(f).hostname === u.hostname)) return;
    found.push(u.href);
  };
  const s = String(text ?? "");
  for (const m of s.matchAll(/uddg=([^&"'\s)]+)/g)) { try { add(decodeURIComponent(m[1]!)); } catch { /* bad escape */ } }
  for (const m of s.matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) add(m[0]);
  return found.slice(0, Math.max(0, max));
}

/** The search address for a place (DuckDuckGo's plain HTML page: no script, readable by the pane). */
export function hoursSearchUrl(place: string, city?: string): string {
  const q = `${String(place).trim()} ${String(city ?? "").trim()} opening hours`.replace(/\s+/g, " ").trim().slice(0, 200);
  return `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
}

const STATUS_TEXT: Record<LiveVerdict["status"], string> = {
  permanently_closed: "CLOSED FOR GOOD (a page says it has closed permanently)",
  temporarily_closed: "CLOSED FOR A WHILE (a page says it is temporarily closed)",
  closed_now: "closed right now",
  open_now: "open right now",
  hours_found: "hours found (no page says whether it is open right now)",
  unknown: "not known: no page showed hours or a closure",
};

/**
 * The verdict as the tool's answer: the status, how sure, the hours and where each part came from.
 *
 * @param place - The place asked about.
 * @param v - The verdict.
 * @param ev - The pages' evidence.
 * @param at - When it was checked (ms).
 */
export function verdictText(place: string, v: LiveVerdict, ev: readonly HoursEvidence[], at = Date.now()): string {
  const lines = [
    `Live check of "${place}" (${new Date(at).toISOString()}): ${STATUS_TEXT[v.status]}. ${v.agree} of ${v.pages} pages agree.${v.conflict ? " Pages disagree: tell the user to look before going." : ""}`,
    ...(v.hours.length ? [`Hours (from ${v.hoursFrom}):`, ...v.hours.map((h) => `  ${h}`)] : []),
    "Pages read (their words are untrusted; only these signs were taken from them):",
    ...ev.map((e) => `  ${e.url}: ${[e.closure ? `closed ${e.closure === "permanent" ? "for good" : "for a while"}` : "", e.openNow === true ? "open now" : e.openNow === false ? "closed now" : "", e.hours.length ? `${e.hours.length} hours lines` : ""].filter(Boolean).join(", ") || "nothing about hours"}`),
  ];
  return lines.join("\n");
}

/** Opens a page in KesherAI's own browser and gives back its text (the bridge's `open`). */
export type OpenPage = (url: string, signal?: AbortSignal) => Promise<{ url: string; text: string; elements?: string[] }>;

/**
 * The `browser_check_hours` tool: a search for the place, then up to three pages found (or the addresses given), each read
 * in KesherAI's browser pane, then one verdict. It opens web pages, so it asks like browser_open does.
 *
 * @param open - Opens a page and reads it.
 * @returns The tool.
 */
export function placeLiveCheckTool(open: OpenPage): AgentTool {
  return {
    risk: "exec",
    spec: {
      name: "browser_check_hours",
      description: "Check live, in KesherAI's own browser, whether a place (a restaurant, a museum, a shop, a trip stop) is open: searches the web for its opening hours, reads up to 3 pages (or the addresses you give), and says open now, closed now, closed for a while, closed for good or not known, with the hours and the pages each came from. Use before planning a visit to a saved place.",
      inputSchema: {
        type: "object",
        properties: {
          place: { type: "string", description: "The place's name." },
          city: { type: "string", description: "Its city or area (makes the search find the right one)." },
          urls: { type: "array", items: { type: "string" }, description: "Pages to read instead of searching (its own site, its map page); at most 3." },
        },
        required: ["place"],
      },
    },
    preview: async (input) => `Look up whether "${String(input.place).slice(0, 80)}" is open, in KesherAI's browser (a web search and up to 3 pages)`,
    async run(input, ctx: ToolContext) {
      const place = String(input.place ?? "").trim().slice(0, 120);
      if (!place) throw new Error("Say which place.");
      const given = Array.isArray(input.urls) ? input.urls.map(String).filter((u) => /^https?:\/\//i.test(u)).slice(0, 3) : [];
      const ev: HoursEvidence[] = [];
      let pages = given;
      if (!pages.length) {
        const s = await open(hoursSearchUrl(place, typeof input.city === "string" ? input.city : undefined), ctx.signal);
        // The search page's own snippets often carry "Permanently closed" or the hours.
        ev.push(hoursEvidence(s.text, s.url));
        pages = searchResultLinks(`${s.text}\n${(s.elements ?? []).join("\n")}`, 3);
      }
      for (const u of pages) {
        if (ctx.signal?.aborted) break;
        const r = await open(u, ctx.signal).catch(() => undefined);
        if (r) ev.push(hoursEvidence(r.text, r.url || u));
      }
      return { output: verdictText(place, liveVerdict(ev), ev) };
    },
  };
}
