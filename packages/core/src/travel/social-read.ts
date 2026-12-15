/**
 * Social-to-map, step 2 (research of 14.12, "Social-to-Map Place Extraction"): when the plain reader (`trip_from_link`,
 * no cookies) hits a login wall or a carousel on a social post, KesherAI's own browser pane can read the post the way
 * the user sees it. Only after the user approves the one post (the approval card, never "Always"), and only what is
 * visible: the caption and the location tags. The pane refuses a page that shows a password or payment-card field (a
 * login wall stays the user's to pass), and this module drops anything in the answer that looks like a card number
 * or a password before the model sees it. Nothing is clicked or typed; nothing is stored.
 */

import type { AgentTool } from "@kesher/agent";
import type { AskJson } from "../tool-router.js";
import { untrusted } from "../browser-safety.js";
import { tripFromLinkText, tripFromText } from "./trip-from-link.js";

/** The social sites the built-in browser may read a post on (exact host or a subdomain of it). */
export const SOCIAL_HOSTS = ["instagram.com", "tiktok.com", "facebook.com", "threads.net", "x.com", "twitter.com", "pinterest.com", "youtube.com", "youtu.be"] as const;

/** What the pane's `social-read` command answers. */
export interface SocialRead {
  /** The visible caption (the post's text under or beside the picture). */
  caption: string;
  /** The visible location tags ("Pantheon, Rome"), in page order. */
  locations: string[];
  /** Set when the page showed a password or payment-card field: nothing else was read. */
  blocked?: "password" | "card";
}

/** Reads one post in the built-in browser (the pane's `social-read`); `undefined` when there is no pane. */
export type SocialReader = (url: string, signal: AbortSignal) => Promise<unknown>;

const MAX_CAPTION = 4_000;
const MAX_LOCATIONS = 20;
const MAX_LOCATION = 120;

/**
 * Whether a link is a post on one of the {@link SOCIAL_HOSTS} (https only).
 *
 * @param url - The link.
 */
export function isSocialUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return SOCIAL_HOSTS.some((s) => h === s || h.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

/**
 * Whether the plain reader's failure on a social post is the kind the built-in browser can get past: a login wall
 * (HTTP 401/403/429, "log in", "sign in"), a page with no transcript, or (for a carousel or a reel) almost no text.
 *
 * @param url - The link.
 * @param error - The reader's error message, when it threw.
 * @param textChars - How much text the reader got, when it did not throw.
 */
export function needsBrowser(url: string, error?: string, textChars?: number): boolean {
  if (!isSocialUrl(url)) return false;
  if (error !== undefined) return /HTTP (401|403|429)|log ?in|sign ?in|transcript|refused/i.test(error);
  return textChars !== undefined && textChars < 200;
}

/** A card number (13-19 digits, spaces or dashes allowed) that passes the Luhn check. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Removes what looks like a secret from visible text: payment-card numbers (Luhn) and `password: …` / `pin: …` pairs.
 *
 * @param text - Visible page text.
 * @returns The text with each secret replaced by `[removed]`.
 */
export function dropSecrets(text: string): string {
  return text
    .replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => (luhn(m.replace(/\D/g, "")) ? "[removed]" : m))
    .replace(/\b(password|passwd|pwd|pin|cvv|cvc|סיסמה)\s*[:=]\s*\S+/giu, "$1: [removed]");
}

/** @returns A one-line, bounded, secret-free string, or undefined when empty. */
function line(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = dropSecrets(v.replace(/\s+/g, " ").trim()).slice(0, max);
  return t || undefined;
}

/**
 * Cleans the pane's answer: only the caption and the location tags, bounded, without secrets.
 *
 * @param v - What the pane answered (anything).
 * @returns The cleaned read, or `undefined` when the answer is not a read.
 */
export function cleanSocialRead(v: unknown): SocialRead | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (o.blocked === "password" || o.blocked === "card") return { caption: "", locations: [], blocked: o.blocked };
  const caption = typeof o.caption === "string" ? dropSecrets(o.caption.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()).slice(0, MAX_CAPTION) : "";
  const seen = new Set<string>();
  const locations: string[] = [];
  for (const l of Array.isArray(o.locations) ? o.locations : []) {
    const t = line(l, MAX_LOCATION);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    locations.push(t);
    if (locations.length >= MAX_LOCATIONS) break;
  }
  return { caption, locations };
}

/**
 * The text the trip extraction reads: the location tags first (they are the surest places), then the caption.
 *
 * @param r - The cleaned read.
 */
export function socialText(r: SocialRead): string {
  return [r.locations.length ? `Location tags: ${r.locations.join("; ")}` : "", r.caption ? `Caption: ${r.caption}` : ""].filter(Boolean).join("\n");
}

/** What the tool needs. */
export interface SocialToolDeps {
  /** The pane's reader; `undefined` (or a function returning it) when the desktop app's pane is not open. */
  reader: () => SocialReader | undefined;
  /** The local model's JSON call (none: the text only). */
  ask?: () => AskJson | undefined;
}

/** The line `trip_from_link` adds when the plain reader met a login wall or a carousel on a social post. */
export const SOCIAL_HINT =
  "This social post needs a sign-in or is a carousel the plain reader cannot see. Offer the user trip_from_social_post: it reads only the visible caption and location tags in KesherAI's built-in browser, after the user approves it.";

/**
 * `trip_from_social_post`: the built-in browser's read of one social post, behind an approval card every time.
 *
 * @param d - The pane's reader and the local model.
 */
export function socialPostTool(d: SocialToolDeps): AgentTool {
  return {
    risk: "read",
    spec: {
      name: "trip_from_social_post",
      description:
        "Read one Instagram, TikTok, Facebook, Threads, X, Pinterest or YouTube post in KesherAI's built-in browser (as the user sees it, signed in) when trip_from_link hit a login wall or a carousel, and list its places for the trip. Reads only the visible caption and location tags; never clicks, types, or reads password or card fields. The user approves each post.",
      inputSchema: { type: "object", properties: { url: { type: "string", description: "The social post's https link." } }, required: ["url"] },
    },
    async gate(input) {
      const url = String(input.url ?? "").trim();
      if (!isSocialUrl(url)) return { action: "deny", reason: "trip_from_social_post reads https posts on Instagram, TikTok, Facebook, Threads, X, Pinterest or YouTube only." };
      return { action: "ask", noAlways: true, reason: `Open ${new URL(url).hostname} in the built-in browser and read only this post's visible caption and location tags (no clicks, no typing, no password or card fields).` };
    },
    async preview(input) {
      return String(input.url ?? "");
    },
    async run(input, ctx) {
      const url = String(input.url ?? "").trim();
      if (!isSocialUrl(url)) return { output: "Error: only https posts on Instagram, TikTok, Facebook, Threads, X, Pinterest or YouTube." };
      const reader = d.reader();
      if (!reader) return { output: "Error: the built-in browser is not open (it is in the desktop app). Ask the user to paste the caption or the place names instead." };
      try {
        const r = cleanSocialRead(await reader(url, ctx.signal));
        if (!r) return { output: "Error: the built-in browser gave no answer for that post." };
        if (r.blocked) return { output: `The post shows a ${r.blocked === "card" ? "payment-card" : "sign-in"} form, so nothing was read. The user signs in themselves in the built-in browser (KesherAI never fills ${r.blocked === "card" ? "card" : "password"} fields); then try again.` };
        const text = socialText(r);
        if (!text) return { output: "The post shows no caption or location tag the browser could see. Ask the user for the place names." };
        const result = await tripFromText(url, "social", text, d, ctx.signal);
        return { output: untrusted(new URL(url).hostname, tripFromLinkText(result), "a social post") };
      } catch (e) {
        return { output: `Error: ${e instanceof Error ? e.message : "could not read the post."}` };
      }
    },
  };
}
