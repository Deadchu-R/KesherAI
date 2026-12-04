/**
 * "Mega chat" mode of the Gemini research reader (Roee, 30.11): the owner may keep ONE Gemini chat (its title starts with
 * "KesherAI hub", or its id is set in the research tab) where he pastes many prompts and runs many scheduled actions. Such
 * a chat is not one result but many: each user message that has a "KesherAI research:" / "KesherAI plan:" / "KesherAI#n"
 * line, with the model's answers after it until the next user message, is one segment (one result).
 *
 * Only segments newer than the last one read are processed: the reader remembers, per chat, the last segment's index
 * and hash, the hashes of the segments it already handled, and the prompts still waiting for their report (a scheduling
 * confirmation only). Old segments are never read again. On a long chat only the tail is read (by default the last
 * {@link MEGA_TAIL} prompts, after scrolling to the bottom; a speed limit set in the research tab), never the whole page.
 *
 * Everything here is pure: gemini-reader.ts opens the page and saves the results.
 */
import { createHash } from "node:crypto";
import type { PageRead } from "./travel/site-read.js";

/**
 * How many prompt segments of a standing chat's tail are read per run by default (a speed limit, set in the research
 * tab; older ones were read before).
 */
export const MEGA_TAIL = 10;

/** The most page text read of a mega chat (its end): about 150 KB. */
export const MEGA_MAX_TEXT = 150_000;

/** A sanity bound on the standing chats set in the research tab (any number in practice). */
export const MAX_MEGA_CHATS = 50;

/** The title prefix that marks a mega chat by itself (no setting needed). */
export const MEGA_TITLE = /^kesherai hub\b/i;

/** How many handled segment hashes are kept per mega chat. */
const KEEP_KNOWN = 200;

/** How many waiting (scheduled) prompts are kept per mega chat. */
const KEEP_PENDING = 50;

const strip = (s: string): string => s.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
const hash = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 16);

const YOU_SAID = /^(?:you said|אמרת)$/i;
const ANSWER_START = /^(?:gemini said|gemini אמר|show thinking|הצגת תהליך החשיבה|הצג את תהליך החשיבה)$/i;
const SCHEDULE = /^schedule this task:/i;
/** The marker line of a design hand-over ("KesherAI design: <title>"); the title is group 1. */
const DESIGN_LINE = /^kesherai design:\s*(.+)$/i;
/** A date or day label Gemini may show beside a message ("Today", "Nov 30", "30.11.2026", "Yesterday"). */
const DATE_LINE = /^(?:today|yesterday|היום|אתמול|\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}(?:, \d{4})?|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?: \d{4})?)$/i;

/** One result of a mega chat. */
export interface MegaSegment {
  /** Its place among the segments read (0 = the oldest one on the page read). */
  index: number;
  kind: "research" | "plan" | "design";
  /** The prompt id ("KesherAI#<n>"), when the line names one. */
  id?: number;
  /** The matching line (the result's title). */
  title: string;
  /** The whole user message. */
  prompt: string;
  /** The answers after it, in order (Gemini's labels left out). */
  answers: string[];
  /** The report: the last answer that is not a scheduling confirmation ("" while only a confirmation came). */
  report: string;
  /** A hash of the title and the report: the segment's identity. */
  hash: string;
  /** A hash of the prompt alone (finds a waiting prompt again once its report arrives). */
  promptKey: string;
  /** The date label the page showed beside it, when it showed one. */
  date?: string;
}

/** What the reader remembers of one mega chat. */
export interface MegaMemo {
  /** The last handled segment's index on the page it was read from (informational when only the tail was read). */
  lastIndex: number;
  /** The last handled segment's hash: only segments after it are new. */
  lastHash: string;
  /** Hashes of every segment handled (newest last), so a segment is never processed twice. */
  known: string[];
  /** Prompts that got only a scheduling confirmation so far: looked at again until their report comes. */
  pending: Array<{ key: string; title: string; id?: number; at: number; dueAt?: number }>;
  /** When it was last read (ms). */
  readAt: number;
  /** The newest date label seen, when the page shows one. */
  lastDate?: string;
}

/** Recognises one line of a user message: the reader's own chatKind, passed in so this file stays pure. */
export type LineKind = (line: string) => { kind: "research" | "plan"; id?: number } | undefined;

/**
 * Whether a sidebar chat is a standing (mega) chat: its id is one set in the research tab, or its title starts with
 * "KesherAI hub".
 *
 * @param c - The chat (id and sidebar title).
 * @param ids - The standing chats set in the settings.
 */
export function isMegaChat(c: { id: string; title: string }, ids: readonly string[]): boolean {
  return ids.includes(c.id) || MEGA_TITLE.test(strip(c.title));
}

/**
 * The matching line of one user message: a leading "Schedule this task:" line (or prefix) is skipped.
 *
 * @param message - The user message's lines.
 * @param kindOf - Recognises a line.
 * @returns The line and its kind, or undefined when the message is not a KesherAI prompt.
 */
function promptLine(message: readonly string[], kindOf: LineKind): { title: string; kind: "research" | "plan" | "design"; id?: number } | undefined {
  for (const raw of message.slice(0, 4)) {
    const l = SCHEDULE.test(raw) ? strip(raw.replace(SCHEDULE, "")) : raw;
    if (!l) continue;
    // A schedule line that carries the start on the same line counts from "KesherAI".
    const at = l.search(/kesherai/i);
    const line = at > 0 ? l.slice(at) : l;
    // "KesherAI design: <title>": finished design boards (html blocks), not research (see designBoards).
    const d = DESIGN_LINE.exec(line);
    if (d) return { kind: "design", title: strip(d[1]!).slice(0, 200) };
    const k = kindOf(line);
    if (k) return { ...k, title: line.slice(0, 200) };
  }
  return undefined;
}

/**
 * Splits a mega chat's page into its segments: each user message with a KesherAI prompt line and the answers after it,
 * until the next user message. User messages without such a line (and their answers) are left out. A segment whose
 * report is still being written is left out too (the caller passes `writing` for the page's last answer).
 *
 * @param read - The page.
 * @param kindOf - Recognises a prompt line (the reader's chatKind with its settings).
 * @param confirmation - Whether an answer is only a scheduling confirmation (the reader's scheduleConfirmation).
 * @param o - `labels`: the sidebar's chat titles, never part of a message; `writing`: the last answer is still coming.
 * @returns The segments, oldest first.
 */
export function megaSegments(read: Pick<PageRead, "text">, kindOf: LineKind, confirmation: (answer: string) => boolean, o: { labels?: ReadonlySet<string>; writing?: boolean } = {}): MegaSegment[] {
  const lines = read.text.split("\n").map(strip).filter((l) => l && !o.labels?.has(l.slice(0, 200).toLowerCase()));
  // Turns: a user message, then its answers (each "Gemini said" starts one; "Show thinking" right after it is the same one).
  const turns: Array<{ user: string[]; answers: string[][]; date?: string }> = [];
  let cur: { user: string[]; answers: string[][]; date?: string } | undefined;
  let inAnswer = false;
  let lastWasStart = false;
  for (const l of lines) {
    if (YOU_SAID.test(l)) {
      cur = { user: [], answers: [] };
      turns.push(cur);
      inAnswer = false;
      lastWasStart = false;
      continue;
    }
    if (!cur) continue;
    if (ANSWER_START.test(l)) {
      if (!lastWasStart) cur.answers.push([]);
      inAnswer = true;
      lastWasStart = true;
      continue;
    }
    lastWasStart = false;
    if (DATE_LINE.test(l)) {
      cur.date = l;
      continue;
    }
    if (inAnswer) cur.answers.at(-1)!.push(l);
    else cur.user.push(l);
  }
  const out: MegaSegment[] = [];
  turns.forEach((t, i) => {
    const m = promptLine(t.user, kindOf);
    if (!m) return;
    const answers = t.answers.map((a) => a.join("\n")).filter(Boolean);
    // The page's last answer still being written: that segment waits for the next run.
    if (o.writing && i === turns.length - 1) return;
    const report = answers.filter((a) => !confirmation(a)).at(-1) ?? "";
    const prompt = t.user.join("\n");
    out.push({ index: out.length, kind: m.kind, ...(m.id !== undefined ? { id: m.id } : {}), title: m.title, prompt, answers, report, hash: hash(`${m.title}\n${report}`), promptKey: hash(prompt), ...(t.date ? { date: t.date } : {}) });
  });
  return out;
}

/**
 * The tail of a long mega chat: only its last `k` segments (the page was scrolled to the bottom; older ones were read
 * before). Indexes are kept as they were.
 *
 * @param segs - The segments, oldest first.
 * @param k - How many to keep (default {@link MEGA_TAIL}).
 */
export function megaTail(segs: readonly MegaSegment[], k = MEGA_TAIL): MegaSegment[] {
  return segs.slice(-Math.max(1, k));
}

/**
 * The page text a mega chat is segmented from: its END, at most `max` characters (a long chat's start was read before).
 * A cut message at the start has no "You said" label left and so is not a segment.
 *
 * @param text - The page's text.
 * @param max - The most characters kept.
 */
export function megaText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const nl = cut.indexOf("\n");
  return nl >= 0 ? cut.slice(nl + 1) : cut;
}

/**
 * The segments to process now: those after the last handled one (found by its hash), plus any earlier prompt that was
 * waiting for its report and now has one. A segment already handled (its hash is known) is never returned, nor one
 * whose report has not come yet (see {@link megaPending}).
 *
 * @param segs - The segments read now, oldest first.
 * @param memo - What was remembered (undefined: the chat was never read, every segment is new).
 */
export function newMegaSegments(segs: readonly MegaSegment[], memo: MegaMemo | undefined): MegaSegment[] {
  if (!memo) return segs.filter((s) => s.report);
  const known = new Set(memo.known);
  const waiting = new Set(memo.pending.map((p) => p.key));
  let from = -1;
  for (let i = segs.length - 1; i >= 0; i--) if (segs[i]!.hash === memo.lastHash) { from = i; break; }
  return segs.filter((s, i) => s.report && !known.has(s.hash) && (i > from || waiting.has(s.promptKey)));
}

/**
 * The prompts of the segments read now that got only a scheduling confirmation (no report yet), merged with the ones
 * already waiting; a prompt whose report has now been handled leaves the list.
 *
 * @param segs - The segments read now.
 * @param before - The prompts waiting before.
 * @param handled - The prompt keys handled now.
 * @param now - The time (ms), for a newly waiting prompt.
 * @param due - When a newly waiting prompt is due (from its schedule line), when known.
 */
export function megaPending(segs: readonly MegaSegment[], before: MegaMemo["pending"], handled: ReadonlySet<string>, now: number, due?: (s: MegaSegment) => number | undefined): MegaMemo["pending"] {
  const out = new Map(before.filter((p) => !handled.has(p.key)).map((p) => [p.key, p]));
  for (const s of segs) {
    if (s.report || handled.has(s.promptKey) || out.has(s.promptKey) || !s.answers.length) continue;
    const d = due?.(s);
    out.set(s.promptKey, { key: s.promptKey, title: s.title, ...(s.id !== undefined ? { id: s.id } : {}), at: now, ...(d !== undefined ? { dueAt: d } : {}) });
  }
  return [...out.values()].slice(-KEEP_PENDING);
}

/**
 * The memo after a run: the cursor moves to the newest handled segment (or stays), the handled hashes are added.
 *
 * @param before - The memo before (undefined the first time).
 * @param segs - The segments read now.
 * @param handled - The segments handled (saved) now.
 * @param pending - The waiting prompts ({@link megaPending}).
 * @param now - The time (ms).
 */
export function nextMegaMemo(before: MegaMemo | undefined, segs: readonly MegaSegment[], handled: readonly MegaSegment[], pending: MegaMemo["pending"], now: number): MegaMemo {
  const last = handled.reduce<MegaSegment | undefined>((a, s) => (!a || s.index > a.index ? s : a), undefined);
  const date = [...segs].reverse().find((s) => s.date)?.date ?? before?.lastDate;
  return {
    lastIndex: last?.index ?? before?.lastIndex ?? -1,
    lastHash: last?.hash ?? before?.lastHash ?? "",
    known: [...(before?.known ?? []), ...handled.map((s) => s.hash)].slice(-KEEP_KNOWN),
    pending,
    readAt: now,
    ...(date ? { lastDate: date } : {}),
  };
}

/**
 * "Read from here" (the research tab's reset for one standing chat): every segment on the page now counts as read, so
 * only what comes after it is processed from the next run on.
 *
 * @param segs - The segments read now.
 * @param now - The time (ms).
 */
export function megaFromHere(segs: readonly MegaSegment[], now: number): MegaMemo {
  return nextMegaMemo(undefined, segs, segs, [], now);
}

/**
 * The text saved for one segment: its prompt (Gemini's "You said" label, as a whole-chat read keeps it) and its report.
 *
 * @param s - The segment.
 */
export function segmentText(s: MegaSegment): string {
  return `You said\n${s.prompt}\nGemini said\n${s.report}`;
}

/** The largest design board saved (bytes); a bigger block is skipped and reported. */
export const MAX_BOARD_BYTES = 200 * 1024;

/** The longest slug of a saved board's file name. */
const MAX_SLUG = 60;

/** One html code block of a design answer, ready to save. */
export interface DesignBoard {
  /** The file's base name (a-z0-9-, at most {@link MAX_SLUG}), before any "-2" or ".PARTIAL". */
  slug: string;
  /** The block's html. */
  html: string;
  /** The block was cut off (no closing `</html>`): saved as `<slug>.PARTIAL.html`, never treated as complete. */
  partial: boolean;
  /** Bigger than {@link MAX_BOARD_BYTES}: not saved, only reported. */
  tooBig: boolean;
}

/**
 * The file-name slug of a board: the first line's HTML comment file name (`<!-- home-screen.html -->`, also
 * `<!-- file: home.html -->`), sanitized to a-z0-9- and at most {@link MAX_SLUG} characters; `fallback` when there is none.
 *
 * @param html - The block's html.
 * @param fallback - The slug used without a usable comment.
 */
export function boardSlug(html: string, fallback: string): string {
  const first = html.split("\n").find((l) => l.trim()) ?? "";
  const m = /^\s*<!--\s*(?:file(?:\s*name)?\s*:\s*)?(.+?)\s*-->/i.exec(first);
  const clean = (m?.[1] ?? "").toLowerCase().replace(/\.html?$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_SLUG).replace(/-+$/, "");
  return clean || fallback;
}

/**
 * Every fenced html code block of a design answer (a fence opened with ```html). A block still open at the end of the
 * answer, or closed without `</html>`, is partial. Names are not made unique here (the saver adds -2, -3).
 *
 * @param report - The answer's text.
 */
export function designBoards(report: string): DesignBoard[] {
  const out: DesignBoard[] = [];
  let cur: string[] | undefined;
  const finish = (): void => {
    if (!cur) return;
    const html = cur.join("\n").trim();
    cur = undefined;
    if (!html) return;
    out.push({ slug: boardSlug(html, `board-${out.length + 1}`), html, partial: !/<\/html>\s*$/i.test(html), tooBig: Buffer.byteLength(html) > MAX_BOARD_BYTES });
  };
  for (const raw of report.split("\n")) {
    const l = raw.trim();
    if (cur) {
      if (/^```\s*$/.test(l)) finish();
      else cur.push(raw);
    } else if (/^```\s*html\s*$/i.test(l)) cur = [];
  }
  finish();
  return out;
}
