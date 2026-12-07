/**
 * How a "Copy many for Gemini" copy reaches Gemini (Roee, 7.12: Gemini's message box cut a 26,000-character paste at
 * ~7,500). Three modes, chosen on the batch card and kept on the PC:
 * - `connector` (default): the clipboard holds a short prompt; Gemini fetches the whole copy (tasks and rules) with the
 *   connector's {@link BATCH_REMOTE.getTool}, in parts. Not in Deep Research chats (Google blocks connectors there).
 * - `link`: the short prompt holds a random hub link (`/gb/<id>`) that serves the copy as plain text for
 *   {@link BATCH_REMOTE.ttlHours} hours or until its tasks are done. Anyone with the link can read it meanwhile, so only
 *   tasks with no private text and no security content go this way. The hub stores nothing: it asks the PC at each
 *   read (the PC must be online).
 * - `text`: the whole copy is pasted (split by the size budget; the rules may live in a Gem).
 * Items a mode cannot carry (Deep Research always; security tasks for a link) go as pasted text copies. Pure: no I/O.
 */
import { BATCH_CLAIM, BATCH_COPY_ID } from "./gemini-batch-claim.js";

/** The ways a copy reaches Gemini. */
export const BATCH_MODES = ["connector", "link", "text"] as const;
/** One of {@link BATCH_MODES}. */
export type BatchMode = (typeof BATCH_MODES)[number];

/** The mode before the owner picks one. */
export const DEFAULT_BATCH_MODE: BatchMode = "connector";

/** The limits of fetching a copy. */
export const BATCH_REMOTE = {
  /** The Gemini connector tool that returns a copy's text, one part per call. */
  getTool: "kesher_batch_get",
  /** The most UTF-8 bytes of one part (a sealed answer holds at most 16 KB of ciphertext). */
  partBytes: 8_000,
  /** The most parts of one copy (a copy is at most 60,000 characters). */
  maxParts: 40,
  /** How long a copy can be fetched (by the connector or the link) after it was made. */
  ttlHours: 24,
  /** The hub address a link lives under: `/gb/<link id>`. */
  linkPath: "/gb",
} as const;

/** A link id: 22 base64url characters (128 random bits), never listed anywhere. */
export const BATCH_LINK_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * Checks a mode from untrusted input.
 *
 * @param x - The value.
 * @returns The mode, or undefined when it is not one.
 */
export function parseBatchMode(x: unknown): BatchMode | undefined {
  return typeof x === "string" && (BATCH_MODES as readonly string[]).includes(x) ? (x as BatchMode) : undefined;
}

/** What one fetch asks: a copy by its id (connector) or by its link id (link), and which part (from 1). */
export interface BatchGetArgs {
  copy?: string;
  link?: string;
  part: number;
}

/**
 * Checks the arguments of a fetch (`kesher_batch_get`, the link route, the PC's `batch-get`).
 *
 * @param x - Untrusted input.
 * @returns The arguments, or an error in words.
 */
export function parseBatchGet(x: unknown): { ok: true; value: BatchGetArgs } | { ok: false; error: string } {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const copy = typeof o.copy === "string" && BATCH_COPY_ID.test(o.copy) ? o.copy : undefined;
  const link = typeof o.link === "string" && BATCH_LINK_ID.test(o.link) ? o.link : undefined;
  if (!copy === !link) return { ok: false, error: "Give the copy id the prompt names (e.g. m4k2x1-1)." };
  const p = o.part === undefined ? 1 : o.part;
  if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > BATCH_REMOTE.maxParts) return { ok: false, error: `part must be a whole number from 1 to ${BATCH_REMOTE.maxParts}.` };
  return { ok: true, value: { ...(copy ? { copy } : {}), ...(link ? { link } : {}), part: p } };
}

/** The UTF-8 size of a text. */
function bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * Splits a copy's text into parts of at most `maxBytes` UTF-8 bytes, at line ends where it can (a longer line is cut
 * between characters, never inside one). Joining the parts gives the text back exactly.
 *
 * @param text - The copy's text.
 * @param maxBytes - The most bytes of one part (default {@link BATCH_REMOTE.partBytes}).
 * @returns The parts (one empty part for an empty text).
 */
export function docParts(text: string, maxBytes: number = BATCH_REMOTE.partBytes): string[] {
  const parts: string[] = [];
  let cur = "";
  let size = 0;
  const push = () => {
    parts.push(cur);
    cur = "";
    size = 0;
  };
  for (const line of text.split(/(?<=\n)/)) {
    const b = bytes(line);
    if (size + b <= maxBytes) {
      cur += line;
      size += b;
      continue;
    }
    if (cur) push();
    if (b <= maxBytes) {
      cur = line;
      size = b;
      continue;
    }
    for (const ch of line) {
      const cb = bytes(ch);
      if (size + cb > maxBytes) push();
      cur += ch;
      size += cb;
    }
  }
  if (cur || !parts.length) push();
  return parts;
}

/** Words that mark a task as security work: such a task never goes out by a public link. */
const SECURITY = /\b(?:security|vulnerab\w*|exploit\w*|CVE-\d+|pentest\w*|secrets?|credentials?|passwords?|passkeys?|api[- ]?keys?|access[- ]tokens?|oauth|encrypt\w*|decrypt\w*|xss|csrf|(?:sql|command|prompt)[- ]injection|malware)\b|אבטח|סיסמ|הצפנ|פריצ/i;

/**
 * True when a task touches security (its title, brief or category name): it is not published by link, only pasted or
 * fetched through the connector.
 *
 * @param item - The task's title and brief.
 */
export function isSecurityItem(item: { title: string; prompt: string }): boolean {
  return SECURITY.test(item.title) || SECURITY.test(item.prompt);
}

/**
 * The short prompt of a connector copy: fetch the copy with {@link BATCH_REMOTE.getTool}, then the claim handshake.
 *
 * @param copy - The copy's id.
 * @param keys - The item keys of the copy.
 * @param parts - How many parts the copy has.
 */
export function connectorPrompt(copy: string, keys: readonly string[], parts: number): string {
  return [
    `KesherAI batch, copy ${copy}: ${keys.length} task${keys.length > 1 ? "s" : ""} (${keys.join(", ")}).`,
    `1. Call the KesherAI connector's ${BATCH_REMOTE.getTool} with copy "${copy}"${parts > 1 ? ` and part 1, then parts 2 to ${parts}` : ""}. Read the whole text: it holds the tasks, their rules and how to deliver them.`,
    `2. Follow its steps: ${BATCH_CLAIM.claimTool} first (copy "${copy}"), do only the accepted tasks, deliver each with its own tool, then ${BATCH_CLAIM.doneTool}.`,
    `If ${BATCH_REMOTE.getTool} is not available in this chat, say "No KesherAI connector here" and stop.`,
  ].join("\n");
}

/**
 * The short prompt of a link copy: open the link (plain text), then the claim handshake.
 *
 * @param url - The link (`<hub>/gb/<id>`).
 * @param copy - The copy's id.
 * @param keys - The item keys of the copy.
 */
export function linkPrompt(url: string, copy: string, keys: readonly string[]): string {
  return [
    `KesherAI batch, copy ${copy}: ${keys.length} task${keys.length > 1 ? "s" : ""} (${keys.join(", ")}).`,
    `1. Open this link and read the whole plain text: ${url}`,
    "   It holds the tasks, their rules and how to deliver them.",
    `2. Follow its steps: ${BATCH_CLAIM.claimTool} first (copy "${copy}"), do only the accepted tasks, deliver each as it says, then ${BATCH_CLAIM.doneTool}.`,
    `If you cannot open the link, say "Cannot open the KesherAI link" and stop.`,
  ].join("\n");
}
