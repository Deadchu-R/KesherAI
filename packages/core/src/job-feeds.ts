/**
 * Tier 2 Israeli job feeds (task r-20261221-58): a daily ingest of Goozali (RSS and its public Telegram channel),
 * Secret Tel Aviv (custom RSS), Geektime (jobs RSS) and Israeli VC portfolio boards into one `jobs` table.
 *
 * Storage: `jobs.db` through `node:sqlite` (Node 22.13+). Where the runtime has none (Electron 33 on Node 20) the
 * ingest is skipped with one log line. A job is keyed by its link, so a daily run only adds what is new.
 * Every source is fetched on its own: one that fails does not stop the others.
 */

import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** One job as the parsers return it. */
export interface FeedJob {
  /** The source id (see {@link JOB_SOURCES}). */
  source: string;
  /** The link to the posting; also the key. */
  url: string;
  title: string;
  company: string;
  location: string;
  /** Plain-text description or the post's text (cut to 4000 characters). */
  description: string;
  /** ISO date when the source gives one, else "". */
  postedAt: string;
}

/** How a source's body is read. */
export type FeedKind = "rss" | "telegram" | "board";

/** A configured source. */
export interface JobSource {
  id: string;
  kind: FeedKind;
  url: string;
  /** For boards: the VC's name, used as the company when a posting names none. */
  label?: string;
}

/** The default sources. Boards are VC portfolio job pages (Getro-style pages with `__NEXT_DATA__`, or JSON-LD). */
export const JOB_SOURCES: JobSource[] = [
  { id: "goozali-rss", kind: "rss", url: "https://goozali.com/feed" },
  { id: "goozali-telegram", kind: "telegram", url: "https://t.me/s/goozali" },
  { id: "secrettlv", kind: "rss", url: "https://jobs.secrettelaviv.com/feed" },
  { id: "geektime", kind: "rss", url: "https://www.geektime.co.il/jobs/feed/" },
  { id: "vc-pitango", kind: "board", url: "https://jobs.pitango.com/jobs", label: "Pitango" },
  { id: "vc-ourcrowd", kind: "board", url: "https://jobs.ourcrowd.com/jobs", label: "OurCrowd" },
  { id: "vc-jvp", kind: "board", url: "https://jobs.jvpvc.com/jobs", label: "JVP" },
];

const MAX_TEXT = 4000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * Turns HTML (or CDATA text) into plain text: tags removed, entities decoded, spaces collapsed.
 *
 * @param s - The markup.
 */
export function htmlToText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t\r\f]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tag(block: string, name: string): string {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? htmlToText(m[1]!) : "";
}

function isoDate(s: string): string {
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
}

/**
 * Splits a job title like "Backend Developer at Wix - Tel Aviv" into title, company and location. Missing parts are "".
 *
 * @param raw - The title text.
 */
export function splitTitle(raw: string): { title: string; company: string; location: string } {
  let title = raw.trim();
  let location = "";
  let company = "";
  const loc = /\s[-–|]\s([^-–|]{2,40})$/.exec(title);
  if (loc && /tel aviv|israel|haifa|jerusalem|remote|hybrid|herzliya|ramat|petah|raanana|beer sheva|תל אביב|ישראל|חיפה|ירושלים|היברידי|מרחוק/i.test(loc[1]!)) {
    location = loc[1]!.trim();
    title = title.slice(0, loc.index).trim();
  }
  const at = /^(.+?)\s(?:at|@|ב-|ב־)\s?(.+)$/i.exec(title);
  if (at) {
    title = at[1]!.trim();
    company = at[2]!.trim();
  }
  return { title, company, location };
}

/**
 * Reads an RSS 2.0 or Atom feed.
 *
 * @param xml - The feed body.
 * @param source - The source id.
 */
export function parseRssJobs(xml: string, source: string): FeedJob[] {
  const out: FeedJob[] = [];
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const it of items) {
    let url = tag(it, "link");
    if (!url) url = /<link[^>]*href=["']([^"']+)["']/i.exec(it)?.[1] ?? tag(it, "guid");
    url = htmlToText(url);
    if (!/^https?:\/\//i.test(url)) continue;
    const parts = splitTitle(tag(it, "title"));
    if (!parts.title) continue;
    // Custom fields some boards add (Secret Tel Aviv): <company>, <location>.
    const company = tag(it, "company") || tag(it, "job_listing:company") || parts.company || tag(it, "dc:creator");
    const location = tag(it, "location") || tag(it, "job_listing:location") || parts.location;
    const description = (tag(it, "description") || tag(it, "content:encoded") || tag(it, "summary") || tag(it, "content")).slice(0, MAX_TEXT);
    out.push({ source, url, title: parts.title, company, location, description, postedAt: isoDate(tag(it, "pubDate") || tag(it, "published") || tag(it, "updated")) });
  }
  return out;
}

/**
 * Reads the public web view of a Telegram channel (`t.me/s/<name>`): each message with a link is one job.
 * The first line of the message is the title; the first link in it is the posting.
 *
 * @param html - The page.
 * @param source - The source id.
 */
export function parseTelegramJobs(html: string, source: string): FeedJob[] {
  const out: FeedJob[] = [];
  const blocks = html.split(/<div class="tgme_widget_message_wrap/).slice(1);
  for (const b of blocks) {
    const textHtml = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(b)?.[1];
    if (!textHtml) continue;
    const text = htmlToText(textHtml);
    const link = /<a [^>]*href="(https?:\/\/(?!t\.me\/)[^"]+)"/.exec(textHtml)?.[1] ?? /href="(https:\/\/t\.me\/[^"/]+\/\d+)"/.exec(b)?.[1];
    if (!link || !text) continue;
    const parts = splitTitle(text.split("\n")[0]!.slice(0, 200));
    if (!parts.title) continue;
    const when = /<time[^>]*datetime="([^"]+)"/.exec(b)?.[1] ?? "";
    out.push({ source, url: htmlToText(link), title: parts.title, company: parts.company, location: parts.location, description: text.slice(0, MAX_TEXT), postedAt: isoDate(when) });
  }
  return out;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function fromObject(o: Record<string, unknown>, source: string, label: string, base: string): FeedJob | undefined {
  const rawUrl = str(o.url) || str(o.applyUrl) || str(o.jobUrl);
  const title = str(o.title) || str(o.name);
  if (!rawUrl || !title) return undefined;
  let url: string;
  try {
    url = new URL(rawUrl, base).toString();
  } catch {
    return undefined;
  }
  const org = o.organization as Record<string, unknown> | undefined;
  const hiring = o.hiringOrganization as Record<string, unknown> | undefined;
  const company = str(org?.name) || str(hiring?.name) || str(o.companyName) || label;
  const locs = Array.isArray(o.locations) ? (o.locations as unknown[]).filter((x): x is string => typeof x === "string").join(", ") : "";
  const addr = (o.jobLocation as { address?: { addressLocality?: unknown } } | undefined)?.address?.addressLocality;
  const created = typeof o.createdAt === "number" ? new Date(o.createdAt * 1000).toISOString() : isoDate(str(o.datePosted) || str(o.createdAt));
  return { source, url, title, company, location: locs || str(addr) || str(o.location), description: htmlToText(str(o.description)).slice(0, MAX_TEXT), postedAt: created };
}

function collect(v: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (depth > 12 || !v || typeof v !== "object") return;
  if (Array.isArray(v)) return v.forEach((x) => collect(x, out, depth + 1));
  const o = v as Record<string, unknown>;
  if ((typeof o.title === "string" || typeof o.name === "string") && (typeof o.url === "string" || typeof o.applyUrl === "string" || typeof o.jobUrl === "string")) out.push(o);
  for (const k of Object.keys(o)) collect(o[k], out, depth + 1);
}

/**
 * Reads a VC portfolio job board: the `__NEXT_DATA__` JSON (Getro boards) and any JSON-LD `JobPosting` blocks.
 *
 * @param html - The page.
 * @param source - The source id.
 * @param label - The VC's name (company fallback).
 * @param base - The page's URL, to resolve relative links.
 */
export function parseBoardJobs(html: string, source: string, label: string, base: string): FeedJob[] {
  const objs: Record<string, unknown>[] = [];
  const blobs = [...html.matchAll(/<script[^>]*(?:id="__NEXT_DATA__"|type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of blobs) {
    try {
      collect(JSON.parse(m[1]!), objs);
    } catch {
      /* a broken block is skipped */
    }
  }
  const seen = new Set<string>();
  const out: FeedJob[] = [];
  for (const o of objs) {
    const j = fromObject(o, source, label, base);
    if (j && !seen.has(j.url)) {
      seen.add(j.url);
      out.push(j);
    }
  }
  return out;
}

/** Fetch with a timeout; the body as text. */
export type JobFetch = (url: string) => Promise<string>;

const defaultFetch: JobFetch = async (url) => {
  const res = await fetch(url, { headers: { "user-agent": "KesherAI-feed/1.0" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

/**
 * Fetches and parses one source.
 *
 * @param src - The source.
 * @param doFetch - The fetcher (injectable for tests).
 */
export async function fetchSourceJobs(src: JobSource, doFetch: JobFetch = defaultFetch): Promise<FeedJob[]> {
  const body = await doFetch(src.url);
  if (src.kind === "rss") return parseRssJobs(body, src.id);
  if (src.kind === "telegram") return parseTelegramJobs(body, src.id);
  return parseBoardJobs(body, src.id, src.label ?? "", src.url);
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS jobs (
  url TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT NOT NULL,
  description TEXT NOT NULL,
  posted_at TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_source ON jobs (source, posted_at DESC);`;

/**
 * Writes jobs into the table: a new link is added, a known one only gets a fresh `last_seen`.
 *
 * @param db - The open database.
 * @param jobs - The jobs.
 * @param now - The time in ms.
 * @returns How many were new.
 */
export function saveJobs(db: DatabaseSync, jobs: FeedJob[], now: number = Date.now()): number {
  db.exec(SCHEMA);
  const ins = db.prepare("INSERT OR IGNORE INTO jobs (url, source, title, company, location, description, posted_at, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const touch = db.prepare("UPDATE jobs SET last_seen = ? WHERE url = ?");
  let added = 0;
  db.exec("BEGIN");
  try {
    for (const j of jobs) {
      const r = ins.run(j.url, j.source, j.title, j.company, j.location, j.description, j.postedAt, now, now);
      if (Number(r.changes) > 0) added++;
      else touch.run(now, j.url);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return added;
}

/**
 * One ingest run over all sources.
 *
 * @param db - The open database.
 * @param sources - The sources (default {@link JOB_SOURCES}).
 * @param doFetch - The fetcher.
 * @param log - Where a failed source is reported.
 * @returns New jobs per source id (-1 for a source that failed).
 */
export async function ingestJobFeeds(db: DatabaseSync, sources: JobSource[] = JOB_SOURCES, doFetch: JobFetch = defaultFetch, log: (line: string) => void = () => undefined): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const src of sources) {
    try {
      result[src.id] = saveJobs(db, await fetchSourceJobs(src, doFetch));
    } catch (e) {
      result[src.id] = -1;
      log(`[jobs] ${src.id}: ${(e as Error).message}`);
    }
  }
  return result;
}

/**
 * Starts the daily ingest: a run 5 minutes after start, then every 24 hours. Without `node:sqlite` it does nothing.
 *
 * @param root - KesherAI's data folder (`jobs.db` lives there).
 * @param log - Where problems and new-job counts are reported.
 * @returns Stops the timers.
 */
export function startJobFeeds(root: string, log: (line: string) => void): () => void {
  let db: DatabaseSync | undefined;
  const run = async () => {
    try {
      if (!db) {
        const mod = await import("node:sqlite");
        db = new mod.DatabaseSync(join(root, "jobs.db"));
        db.exec("PRAGMA journal_mode = WAL");
      }
      const res = await ingestJobFeeds(db, JOB_SOURCES, defaultFetch, log);
      const added = Object.values(res).reduce((a, n) => a + Math.max(0, n), 0);
      if (added) log(`[jobs] ${added} new jobs`);
    } catch (e) {
      log(`[jobs] ingest skipped: ${(e as Error).message}`);
    }
  };
  const first = setTimeout(() => void run(), 5 * 60_000);
  const every = setInterval(() => void run(), 24 * 3600_000);
  first.unref?.();
  every.unref?.();
  return () => (clearTimeout(first), clearInterval(every));
}
