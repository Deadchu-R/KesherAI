/**
 * Share links (like ChatGPT's, LibreChat's and Open WebUI's): the user shares a chat as a read-only web page at
 * `/s/<token>`, reachable wherever KesherAI is (over "Access from anywhere" from the internet). A share is a snapshot
 * of the chat when it was made or last updated (same link): only what the user wrote and the answers, never tool
 * steps, approvals or instructions; attached files by name only; local paths and anything that looks like a key are
 * hidden. The token (128 bits) is the only key, so each share can be revoked on its own, and expires (7 days by default).
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import type { ShareReplies } from "./shared-chat.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedCommands } from "./owned-commands.js";
import { writeDurable } from "./store-lock.js";

/** One message in a share. */
export interface SharedMessage {
  role: "user" | "assistant";
  text: string;
  /** Attached files, by name. */
  files?: string[];
}

/** A share. */
export interface Share {
  /** For the owner's list and revoking (not secret). */
  id: string;
  /** The secret part of the link. */
  token: string;
  convId: string;
  title: string;
  messages: SharedMessage[];
  createdAt: string;
  updatedAt: string;
  /** When the link stops working (none: until revoked). */
  expiresAt: string | null;
  views: number;
  /** The sharer's interface language: the page's labels and direction. */
  lang?: "he" | "en";
  /** "Allow replies" for the project's guests (shared-chat.ts); missing: off. */
  replies?: ShareReplies;
}

/** What the share list shows (no messages). */
export type ShareSummary = Omit<Share, "messages"> & { messages: number };

/** What a chat's events look like, as far as a share reads them. */
export interface ChatEvent {
  type: string;
  text?: string;
}

const ATTACHED = /\[(?:Attached|קובץ מצורף|מצורף)\s*:\s*([^\]\n]+)\]/g;

/**
 * Hides what a shared page must not show: local paths (they hold the Windows user name) and things that look like
 * keys, tokens or passwords.
 *
 * @param text - A message.
 * @param home - This computer's home folder.
 * @returns The text to publish.
 */
export function cleanForShare(text: string, home = homedir()): string {
  let t = text;
  if (home && home.length > 3) t = t.split(home).join("~").split(home.replace(/\\/g, "/")).join("~");
  return t
    .replace(/\b[A-Za-z]:[\\/]Users[\\/][^\\/\s"'`)\]]+/gi, "~")
    .replace(/(^|[\s"'`(])\/(?:home|Users)\/[^/\s"'`)\]]+/g, "$1~")
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "$1-…")
    .replace(/\b(ghp|gho|ghu|ghs|github_pat|hf|xox[abp])_[A-Za-z0-9_]{8,}/g, "$1_…")
    .replace(/\bkd_[A-Za-z0-9_-]{8,}/g, "kd_…")
    .replace(/\b(Bearer|token|apikey|api_key|password|secret)([=: ]+)[^\s&"']{4,}/gi, "$1$2…")
    .replace(/(https?:\/\/)[^\s/:@]+:[^\s/@]+@/g, "$1…@")
    .replace(/([?&](?:token|key|sig|signature)=)[^\s&"']+/gi, "$1…");
}

/**
 * The messages of a share: what the user wrote and the final answers, cleaned; files by name.
 *
 * @param events - The chat's events.
 * @returns The messages (empty when there is nothing to share).
 */
export function snapshotOf(events: readonly ChatEvent[]): SharedMessage[] {
  const out: SharedMessage[] = [];
  for (const e of events) {
    if ((e.type !== "user" && e.type !== "assistant") || typeof e.text !== "string") continue;
    const files = [...e.text.matchAll(ATTACHED)].map((m) => m[1]!.trim().split(/[\\/]/).pop()!).filter(Boolean);
    const text = cleanForShare(e.text.replace(ATTACHED, "").replace(/\n{3,}/g, "\n\n").trim());
    if (!text && !files.length) continue;
    out.push({ role: e.type, text: text.slice(0, 100_000), ...(files.length ? { files: files.map((f) => cleanForShare(f)) } : {}) });
  }
  return out.slice(-500);
}

/** One change of the shares' file. */
type ShareChange = { op: "put"; share: Share } | { op: "replies"; convId: string; replies: ShareReplies } | { op: "revoke"; id: string } | { op: "view"; id: string };

/** Makes a change to the list, as kesherd does (port/share_writes.rs; change both sides together). */
function applyChange(list: Share[], c: ShareChange): void {
  if (c.op === "put") {
    const i = list.findIndex((s) => s.convId === c.share.convId);
    if (i < 0) list.push(c.share);
    else list[i] = c.share;
    return;
  }
  const i = list.findIndex((s) => (c.op === "replies" ? s.convId === c.convId : s.id === c.id || (c.op === "revoke" && s.convId === c.id)));
  if (i < 0) return;
  if (c.op === "revoke") list.splice(i, 1);
  else if (c.op === "view") list[i]!.views++;
  else list[i]!.replies = c.replies;
}

/** The shares, in one file. Changes are made under its lock, by kesherd when it is on. */
export class ShareStore {
  private readonly owned: OwnedCommands;
  private cache: { as: string; list: Share[] } | undefined;

  /**
   * @param file - shares.json in KesherAI's data folder.
   * @param kesherd - Whether and where kesherd runs.
   */
  constructor(file: string, kesherd?: () => KesherdPortOptions | undefined) {
    this.owned = new OwnedCommands(file, "/store/shares", kesherd);
  }

  /** The list as the file holds it now; read again only when the file changed. Not to be changed by the caller. */
  private async all(): Promise<Share[]> {
    const as = await stat(this.owned.file, { bigint: true }).then((f) => `${f.mtimeNs}:${f.size}:${f.ino}`, () => "none");
    if (this.cache?.as !== as) this.cache = { as, list: await this.parse() };
    return this.cache.list;
  }

  private async parse(): Promise<Share[]> {
    const text = await this.owned.text();
    try {
      const v = JSON.parse(text ?? "[]") as unknown;
      return Array.isArray(v) ? (v as Share[]) : [];
    } catch {
      return [];
    }
  }

  /** Makes a change: kesherd does, else this does. Call it inside `owned.one`. */
  private async change(c: ShareChange): Promise<void> {
    this.cache = undefined;
    if (await this.owned.send(c)) return;
    await this.owned.locked(async () => {
      const list = await this.parse();
      applyChange(list, c);
      await writeDurable(this.owned.file, JSON.stringify(list), 0o600);
    });
  }

  /** @returns The shares, newest first, without their messages. */
  async list(): Promise<ShareSummary[]> {
    return (await this.all()).map((s) => ({ ...s, messages: s.messages.length })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Shares a chat, or updates its share (same link, a new snapshot and expiry).
   *
   * @param convId - The chat.
   * @param title - Its title.
   * @param messages - The snapshot.
   * @param days - How long the link works (0: until revoked).
   * @param now - The time (tests pass their own).
   * @param lang - The sharer's interface language (the page's labels).
   * @returns The share.
   */
  async share(convId: string, title: string, messages: SharedMessage[], days: number, now = Date.now(), lang: "he" | "en" = "en"): Promise<Share> {
    if (!messages.length) throw Object.assign(new Error("There is nothing to share in this chat yet."), { code: 400 });
    return this.owned.one(async () => {
      const old = (await this.all()).find((x) => x.convId === convId);
      const at = new Date(now).toISOString();
      const expiresAt = days > 0 ? new Date(now + Math.min(days, 365) * 86_400_000).toISOString() : null;
      const fresh = { title: cleanForShare(title).slice(0, 200), messages };
      const s: Share = old ? { ...old, ...fresh, updatedAt: at, expiresAt, lang } : { id: randomBytes(6).toString("hex"), token: randomBytes(16).toString("base64url"), convId, ...fresh, createdAt: at, updatedAt: at, expiresAt, views: 0, lang };
      await this.change({ op: "put", share: s });
      return s;
    });
  }

  /**
   * @param convId - A chat.
   * @returns Its share, if it has one.
   */
  async ofChat(convId: string): Promise<ShareSummary | undefined> {
    return (await this.list()).find((s) => s.convId === convId);
  }

  /**
   * Opens a share by its link (and counts the view).
   *
   * @param token - The link's token.
   * @param now - The time.
   * @returns The share, or undefined when there is none or it expired.
   */
  async open(token: string, now = Date.now()): Promise<Share | undefined> {
    if (!/^[\w-]{22}$/.test(token)) return undefined;
    const s = (await this.all()).find((x) => x.token === token);
    if (!s || (s.expiresAt && Date.parse(s.expiresAt) <= now)) return undefined;
    // The page does not wait for the count.
    void this.owned.one(() => this.change({ op: "view", id: s.id })).catch(() => undefined);
    return { ...s, views: s.views + 1 };
  }

  /**
   * A chat's share as it is kept (with its reply settings), without counting a view.
   *
   * @param convId - The chat.
   * @returns The share, or undefined when there is none or it expired.
   */
  async live(convId: string, now = Date.now()): Promise<Share | undefined> {
    const s = (await this.all()).find((x) => x.convId === convId);
    return s && !(s.expiresAt && Date.parse(s.expiresAt) <= now) ? s : undefined;
  }

  /**
   * Changes a share's reply settings (shared-chat.ts updateReplies checks them first).
   *
   * @param convId - The chat.
   * @param change - Gets the settings now, returns the new ones (or an error to show).
   * @returns The new settings, an error, or undefined when the chat has no share.
   */
  async setReplies(convId: string, change: (old: ShareReplies | undefined, share: Share) => ShareReplies | { error: string }): Promise<ShareReplies | { error: string } | undefined> {
    return this.owned.one(async () => {
      const s = await this.live(convId);
      if (!s) return undefined;
      const next = change(s.replies, s);
      if (!("error" in next)) await this.change({ op: "replies", convId, replies: next });
      return next;
    });
  }

  /**
   * Revokes a share: its link stops working at once.
   *
   * @param id - The share's id.
   * @returns Whether there was one.
   */
  async revoke(id: string): Promise<boolean> {
    return this.owned.one(async () => {
      if (!(await this.all()).some((s) => s.id === id || s.convId === id)) return false;
      await this.change({ op: "revoke", id });
      return true;
    });
  }
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Bold and inline code inside escaped text (nothing else: no links, no pictures). */
const inline = (t: string) => t.replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");

/** A message's text as safe HTML: code blocks as <pre>, the rest as paragraphs (no links, no pictures, no scripts). */
function body(text: string): string {
  return text
    .split(/```[^\n]*\n?/)
    .map((part, i) => (i % 2 ? `<pre>${esc(part.replace(/\n$/, ""))}</pre>` : part.split(/\n{2,}/).filter((p) => p.trim()).map((p) => `<p dir="auto">${inline(esc(p)).replace(/\n/g, "<br>")}</p>`).join("")))
    .join("");
}

/** The headers a shared page goes out with: nothing runs or loads from it, search engines leave it out. */
export const SHARE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

/**
 * The read-only page of a share: plain HTML and CSS, no script.
 *
 * @param s - The share (undefined: the "no longer shared" page).
 * @returns The page.
 */
export function sharePage(s: Share | undefined): string {
  const css = `body{margin:0;background:#141414;color:#e8e8e8;font:16px/1.6 system-ui,sans-serif}main{max-width:760px;margin:0 auto;padding:24px 16px 64px}h1{font-size:20px;margin:0 0 4px}.meta{color:#999;font-size:13px;margin:0 0 24px}.m{margin:0 0 20px}.user{background:#262626;border-radius:12px;padding:10px 14px;margin-inline-start:15%}.who{font-size:12px;color:#999;margin:0 0 4px}pre{background:#0b101a;border:1px solid #333;border-radius:8px;padding:10px;overflow-x:auto;white-space:pre;direction:ltr;text-align:left;font:13px ui-monospace,monospace}.files{font-size:13px;color:#bbb}code{font:13px ui-monospace,monospace;background:rgba(127,127,127,.18);border-radius:4px;padding:1px 4px}p{margin:0 0 8px;overflow-wrap:anywhere}@media(prefers-color-scheme:light){body{background:#fff;color:#1b1b1b}.user{background:#f1f1f1}pre{background:#f6f8fa;border-color:#ddd}}`;
  const he = s?.lang === "he";
  const T = (h: string, e: string) => (he ? h : e);
  const head = (title: string) => `<!doctype html><html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${css}</style></head>`;
  if (!s) return `${head("Not shared")}<body><main><h1>This link is no longer shared</h1><p class="meta">It was revoked or it expired. Ask the person who sent it for a new one.</p></main></body></html>`;
  const msgs = s.messages
    .map((m) => `<section class="m ${m.role}"><p class="who">${m.role === "user" ? T("שאלה", "Question") : T("תשובה", "Answer")}</p>${m.files?.length ? `<p class="files">📎 ${m.files.map(esc).join(", ")}</p>` : ""}${body(m.text)}</section>`)
    .join("");
  return `${head(s.title)}<body><main><h1 dir="auto">${esc(s.title)}</h1><p class="meta">${T("שותף מקשר", "Shared from KesherAI")} · ${esc(s.updatedAt.slice(0, 10))} · ${T("לקריאה בלבד", "read-only")}</p>${msgs}</main></body></html>`;
}
