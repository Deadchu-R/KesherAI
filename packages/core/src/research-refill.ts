/**
 * The research queue refills itself (autonomy loop 5/5; Research › Agents card, "Fill the research queue by itself").
 * When fewer than {@link REFILL.low} research prompts wait for the Gemini agents (checked every hour and right after a
 * submission), new research prompts are made up to {@link REFILL.fill} waiting, at most {@link REFILL.dailyCap} new a day.
 *
 * Where the new topics come from, in order:
 * 1. docs/WORK_LIST.md: open items whose research is missing, thin or to redo, or marked "(research first)"
 *    ({@link workListResearch}); a "split it into N small asks (a; b; c)" note becomes one topic per ask.
 * 2. Work waiting for its research: the work list's "Skipped until their Gemini research arrives: …" line and the task
 *    inbox's tasks waiting for research.
 * 3. Topics a "what to research next" report proposed (its Tasks), then, when nothing else is left, one new
 *    "What to research next" prompt built from the work list's category order ({@link nextTopicsPrompt}).
 *
 * Every topic is checked against the waiting prompts, the research library and the prompts done in the last 30 days
 * ({@link sameTask}), and anything that looks private (a path, an address, the owner's name) is left out.
 *
 * Pure functions only; the Gemini reader (gemini-reader.ts) keeps the state and makes the prompts.
 */
import { categoryRank, classifyCategory, type TaskCategory } from "@kesher/shared";
import { sameTask } from "./research-tasks.js";

/** The refill's numbers. */
export const REFILL = {
  /** Refill when fewer prompts than this wait. */
  low: 4,
  /** Fill up to this many waiting. */
  fill: 6,
  /** At most this many new prompts a day. */
  dailyCap: 8,
  /** How often the timer checks. */
  everyMs: 3_600_000,
  /** A topic done within this many days is not asked again. */
  doneDays: 30,
} as const;

/** The work-list reference of the "what to research next" prompt (its report's Tasks become research topics). */
export const NEXT_REF = "research-next";

/** The refill's state, kept in the reader's file. */
export interface RefillState {
  /** "Fill the research queue by itself" (default on). */
  on: boolean;
  /** The local day the count is for (YYYY-MM-DD). */
  day: string;
  /** New prompts made on {@link day}. */
  addedToday: number;
  /** The last check (ms). */
  lastCheckAt?: number;
  /** Topics a "what to research next" report proposed, not yet made into prompts (oldest first). */
  next: string[];
}

/** A fresh refill state. */
export const REFILL_DEFAULTS: RefillState = { on: true, day: "", addedToday: 0, next: [] };

/**
 * Checks a saved (or partly saved) refill state.
 *
 * @param x - What the file held.
 * @returns A whole, valid state.
 */
export function cleanRefill(x: unknown): RefillState {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const added = Number(o.addedToday);
  return {
    on: o.on !== false,
    day: typeof o.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.day) ? o.day : "",
    addedToday: Number.isInteger(added) && added > 0 ? Math.min(added, 1000) : 0,
    ...(typeof o.lastCheckAt === "number" && Number.isFinite(o.lastCheckAt) ? { lastCheckAt: o.lastCheckAt } : {}),
    next: Array.isArray(o.next) ? o.next.filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.slice(0, 300)).slice(-20) : [],
  };
}

/** Where a candidate topic came from. */
export type RefillSource = "work-list" | "waiting" | "next" | "plan";

/** One topic the refill may make a prompt for. */
export interface RefillCandidate {
  topic: string;
  /** What asked for it (shown with the prompt; a work-list section, "inbox" or {@link NEXT_REF}). */
  ref: string;
  source: RefillSource;
  /** Its category (task-category.ts); absent: guessed from the topic and what asked for it. */
  category?: TaskCategory;
}

/** A topic already asked or researched: waiting prompts, done prompts and library reports. */
export interface TakenTopic {
  topic: string;
  /** When it was done (ms); undefined: still waiting, or a library report without a date (always taken). */
  doneAt?: number;
}

/** The local day of a time, as YYYY-MM-DD. */
export const dayOf = (ms: number): string => new Date(ms).toLocaleDateString("sv-SE");

/**
 * Whether the hourly check is due.
 *
 * @param s - The refill state.
 * @param now - The time now (ms).
 */
export function refillDue(s: RefillState, now: number): boolean {
  return s.lastCheckAt === undefined || now - s.lastCheckAt >= REFILL.everyMs;
}

/** Text that must never go into a prompt: paths, addresses, the owner's name, keys. */
const PRIVATE = /[A-Za-z]:[\\/]|(?:^|\s)[~/](?:home|Users|mnt|sessions)\b|\\Users\\|[\w.+-]+@[\w-]+\.[\w.]+|\bRoee\b|https?:\/\/(?:localhost|127\.|192\.168\.|10\.)/i;

/**
 * Makes a work-list phrase into a public research topic: no bold marks, check marks, dated or id notes in brackets,
 * "not built", or the owner's name; one line, at most 300 characters.
 *
 * @param text - The phrase.
 * @returns The topic, or "" when nothing useful (or something private) is left.
 */
export function cleanTopic(text: string): string {
  const t = text
    .replace(/\*\*/g, "")
    .replace(/[✅⬜🔨]/gu, "")
    .replace(/\((?:[^()]*\b(?:research first|Roee|inbox|r-\d{8}|c-\d{8}|\d{1,2}\.\d{1,2})\b[^()]*)\)/gi, "")
    .replace(/\bresearch first\b/gi, "")
    .replace(/\bnot built\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,:;.])(?=\s|$)/g, "$1")
    .replace(/^[\s,:;.—-]+|[\s,:;—-]+$/g, "")
    .trim()
    .slice(0, 300);
  return PRIVATE.test(t) || t.length < 8 ? "" : t;
}

/** Splits at commas outside brackets. */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** One work-list item: its first line and the lines that continue it, and the section it is in. */
interface Entry {
  head: string;
  text: string;
  section: string;
}

const BULLET = /^(\s*)(?:[-*]|\d+\.)\s+(.*)$/;

/** The work list's items, each with its continuation lines. */
function entries(list: string): Entry[] {
  const out: Entry[] = [];
  let section = "";
  let cur: Entry | undefined;
  for (const line of list.split(/\r?\n/)) {
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      section = h[1]!.replace(/\s*\(.*$/, "").trim();
      cur = undefined;
      continue;
    }
    const b = BULLET.exec(line);
    if (b) {
      cur = { head: b[2]!.trim(), text: b[2]!.trim(), section };
      out.push(cur);
    } else if (cur && /^\s+\S/.test(line)) cur.text += ` ${line.trim()}`;
    else cur = undefined;
  }
  return out;
}

/** An item still open: not done (✅), not being built (🔨), not an old note. */
const isOpen = (e: Entry) => !/^(?:✅|🔨|\(old\))/u.test(e.head);
const THIN = /\bresearch\b[^;]{0,80}?\b(?:came back thin|is thin|missing|to redo|redo)\b|\bredo\b[^.;]{0,40}\bresearch\b/i;
const FIRST = /\bresearch first\b/i;

/**
 * The work list's items that still need research: open items marked "(research first)" (unless they already name an
 * inbox research), and items whose research is missing, thin or to redo. A "split it into N small asks (a; b; c)" note
 * gives one topic per ask, each led by the item's title.
 *
 * @param list - docs/WORK_LIST.md's text.
 * @returns The topics, in the list's order.
 */
export function workListResearch(list: string): RefillCandidate[] {
  const out: RefillCandidate[] = [];
  for (const e of entries(list)) {
    if (!isOpen(e)) continue;
    const thin = THIN.test(e.text);
    if (!thin && !(FIRST.test(e.text) && !/\binbox [rc]-\d{8}/i.test(e.text))) continue;
    // The item's own title: its bold part, else its first line up to a "First:" or a note.
    const bold = /\*\*([^*]+)\*\*/.exec(e.head)?.[1];
    const title = cleanTopic(bold ?? e.head.split(/\s(?:—|First:)\s?/)[0]!);
    if (!title) continue;
    const ref = cleanTopic(e.section) || "work list";
    const split = /split (?:it )?into \d+ small asks \(([^)]+)\)/i.exec(e.text);
    if (split) {
      for (const ask of splitTop(split[1]!, ";")) {
        const topic = cleanTopic(`${title}: ${ask}`);
        if (topic) out.push({ topic, ref, source: "work-list" });
      }
      continue;
    }
    const topic = bold ? cleanTopic(`${bold}${e.head.slice(e.head.indexOf(bold) + bold.length + 2)}`) : title;
    if (topic) out.push({ topic, ref, source: "work-list" });
  }
  return out;
}

/**
 * The work list's "Skipped until their Gemini research arrives: a, b, c" line (it may go on over the next lines):
 * one topic each.
 *
 * @param list - docs/WORK_LIST.md's text.
 */
export function skippedForResearch(list: string): RefillCandidate[] {
  const lines = list.split(/\r?\n/);
  const out: RefillCandidate[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*skipped until (?:its|their) (?:gemini )?research arrives:\s*(.*)$/i.exec(lines[i]!);
    if (!m) continue;
    let text = m[1]!;
    for (let j = i + 1; j < lines.length && lines[j]!.trim() && !BULLET.test(lines[j]!) && !/^#/.test(lines[j]!); j++) text += ` ${lines[j]!.trim()}`;
    for (const part of splitTop(text.replace(/\.\s*$/, ""), ",")) {
      const topic = cleanTopic(part);
      if (topic) out.push({ topic, ref: "waiting for research", source: "waiting" });
    }
  }
  return out;
}

/**
 * The work list's categories still open, in "Order of work by whole categories" order (their bold names).
 *
 * @param list - docs/WORK_LIST.md's text.
 */
export function categoryOrder(list: string): string[] {
  return entries(list)
    .filter((e) => /^order of work by whole categories/i.test(e.section) && isOpen(e) && /^\*\*/.test(e.head))
    .map((e) => cleanTopic(/\*\*([^*]+)\*\*/.exec(e.head)?.[1] ?? ""))
    .filter(Boolean);
}

/**
 * The "What to research next" topic: pick the next research topics, the category in progress first. Its report's
 * Tasks become research prompts ({@link RefillState.next}).
 *
 * @param categories - The open categories in order ({@link categoryOrder}).
 */
export function nextTopicsPrompt(categories: readonly string[]): string {
  const cats = categories.slice(0, 4);
  const focus = cats.length ? ` Follow the order of work by categories: ${cats.join("; ")} (the first is in progress).` : "";
  return `What to research next — pick the next research topics for KesherAI.${focus} Give 3–6 topics, each one small, answerable research question in the Tasks: line (size S or M).`.slice(0, 300);
}

/** How many open categories (the current one and the next ones) the refill keeps the queue filled for. */
export const LOOK_AHEAD = 3;

/** At most this many topics one report's "what to research next" section becomes ({@link reportProposals}). */
export const PROPOSAL_CAP = 8;

/** How many suggested topics the reader keeps in all; the oldest are dropped past it. */
export const PROPOSALS_KEEP = 40;

/**
 * A follow-up research topic a finished report proposed: shown in Research as a suggestion to approve or reject (the
 * state "proposed"). Not a prompt yet — never sent to Gemini and never counted in the queue. Approving it makes a
 * normal prompt (gemini-reader.ts `proposalAction`).
 */
export interface ProposedTopic {
  /** The topic to research: public text only ({@link cleanTopic}), one line, at most 300 characters. */
  title: string;
  /** Why it is worth researching, in the report's own words (one line, at most 300 characters). */
  why: string;
  /** Deep Research needed: the topic or the report says so — never the topic's length. */
  deep: boolean;
  /** Set when Research approves it (a prompt was made and sent from it). */
  approvedAt?: number;
  /** Set when Research rejects it: kept so it is never offered again. */
  rejectedAt?: number;
}

/** A report section listing what to research next, in the shapes the models write it (English and Hebrew). */
const NEXT_HEADING =
  /^(?:what\s+to\s+research\s+next|what\s+else\s+to\s+research|next\s+research\s+(?:topics|questions|ideas|steps)?|research\s+(?:topics|questions)\s+(?:for\s+)?(?:follow[ -]?up|next|further|to\s+explore)|topics?\s+to\s+research|further\s+research\s+(?:topics|questions|ideas)?|suggested\s+(?:follow[ -]?up\s+)?research|רעיונות?\s+למחקר|הצעות?\s+(?:ל|של)?מחקר|מה\s+(?:עוד\s+)?ל(?:מחקר|חקור)|נושאי?\s+מחקים?\s+(?:הבאים|להמשך|הבא))/i;

/** Whether a report line is the heading of a "what to research next" section (its markdown decoration ignored). */
function isNextHeading(line: string): boolean {
  const t = line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\s*(?:>\s*)+/, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s*[:—–-]\s*$/, "")
    .trim();
  return !!t && NEXT_HEADING.test(t);
}

/**
 * The lines of a report's "what to research next" section: from its heading to the next heading (or the end), else [].
 *
 * @param text - The whole report.
 */
function nextSectionLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => isNextHeading(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^#{1,6}\s+\S/.test(l) || /^\*\*[^*]+\*\*\s*$/.test(l.trim()) || /^(?:-{3,}|={3,})\s*$/.test(l.trim())) break;
    out.push(l);
  }
  return out;
}

/** One suggested item's line into its topic and its why: bold, dash or colon separates them. */
function splitSuggestion(raw: string): { title: string; why: string } {
  const t = raw.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  const m = /^(.{3,160}?)(?:\s+(?:—|–|-)\s+|\s*:\s+)([\s\S]*)$/.exec(t);
  return { title: (m?.[1] ?? t).trim(), why: (m?.[2] ?? "").trim().slice(0, 300) };
}

/** The item's own words saying it needs Deep Research (the topic says deep / מעמיק). */
const DEEP_ITEM = /\bdeep(?:\s+research)?\b|מעמיק/i;
/** The item saying Deep Research is NOT needed, so "deep" elsewhere in it does not decide. */
const DEEP_ITEM_NO = /\bdeep\s+research\s*(?::|–|-)?\s*(?:no|false|not\s+needed|unnecessary|skip)\b|מחקר\s+מעמיק\s*(?::|–|-)?\s*לא/i;
/** The report itself saying these suggestions need Deep Research. */
const DEEP_REPORT =
  /\bdeep\s+research\s+(?:is\s+)?(?:needed|required|necessary)\b|\bneeds?\s+deep\s+research\b|deep\s+research\s+(?:is\s+)?(?:for|on|of)\s+(?:all|each|these|them)\b|נדרש(?:ה)?\s+מחקר\s+מעמיק|מחקר\s+מעמיק\s+נדרש/i;

/**
 * The "what to research next" suggestions of a finished research report: up to {@link PROPOSAL_CAP} topics, each with
 * its why and whether it needs Deep Research. Private text is dropped (cleanTopic, like every prompt), and a topic
 * already asked (`taken`: the prompts' titles and topics) or already proposed is not suggested again.
 *
 * @param text - The whole report.
 * @param taken - Topics already asked or researched, and suggestions already proposed.
 * @returns The suggestions in the report's order; [] when the report has no such section.
 */
export function reportProposals(text: string, taken: readonly string[] = []): ProposedTopic[] {
  const section = nextSectionLines(text);
  if (!section.length) return [];
  const paras = section.filter((l) => l.trim());
  const raws: string[] = [];
  if (paras.some((l) => /^[-*]\s+|\d+[.)]\s+/.test(l.trim()))) {
    // Bulleted or numbered: each item starts at its marker, its following lines continue it.
    let cur: string | undefined;
    const push = () => {
      if (cur?.trim()) raws.push(cur.trim());
      cur = undefined;
    };
    for (const l of paras) {
      const b = /^([-*]|\d+[.)])\s+(.*)$/.exec(l.trim());
      if (b) {
        push();
        cur = b[2]!;
      } else if (cur !== undefined) cur += ` ${l.trim()}`;
      else push();
    }
    push();
  } else {
    // No markers: each blank-line-separated paragraph is one suggestion.
    let cur: string[] = [];
    for (const l of section) {
      if (l.trim()) cur.push(l.trim());
      else if (cur.length) {
        raws.push(cur.join(" "));
        cur = [];
      }
    }
    if (cur.length) raws.push(cur.join(" "));
  }
  const deepReport = DEEP_REPORT.test(text);
  const out: ProposedTopic[] = [];
  for (const raw of raws) {
    const { title: rawTitle, why } = splitSuggestion(raw);
    const title = cleanTopic(rawTitle);
    if (!title) continue;
    if (taken.some((t) => sameTask(t, title)) || out.some((p) => sameTask(p.title, title))) continue;
    out.push({ title, why, deep: deepReport || (DEEP_ITEM.test(raw) && !DEEP_ITEM_NO.test(raw)) });
    if (out.length >= PROPOSAL_CAP) break;
  }
  return out;
}

/**
 * The categories still open in "Order of work by whole categories", in that order (`0a`, `0b`, `0c`, `1`…`10`). A
 * category is open unless its block (its line and the lines under it, up to the next category) has a ✅ and no ⬜.
 *
 * @param list - docs/WORK_LIST.md's text.
 */
export function openCategoryIds(list: string): TaskCategory[] {
  const out: TaskCategory[] = [];
  let inSection = false;
  let cur: { id: TaskCategory; text: string } | undefined;
  const close = () => {
    if (cur && (cur.text.includes("⬜") || !cur.text.includes("✅"))) out.push(cur.id);
    cur = undefined;
  };
  for (const line of list.split(/\r?\n/)) {
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      close();
      inSection = /^order of work by whole categories/i.test(h[1]!);
      continue;
    }
    if (!inSection) continue;
    const m = /^(0a|0b|0c|10|[1-9])\.\s/.exec(line);
    if (m) {
      close();
      cur = { id: m[1] as TaskCategory, text: line };
    } else if (cur) cur.text += `\n${line}`;
  }
  close();
  return out;
}

/**
 * Puts candidate topics in the order research should arrive: first the topics of work that is blocked waiting for its
 * research (source "waiting"), then the topics of the current open category and the next ones ({@link LOOK_AHEAD}),
 * then the rest; inside each group by category order (0a → … → future), then as given (oldest first). The "plan" prompt
 * always stays last.
 *
 * @param candidates - The topics as the sources gave them.
 * @param open - The open categories in order ({@link openCategoryIds}); empty: no look-ahead window, only category order.
 * @returns The same topics, each with its category, in the new order.
 */
export function orderCandidates(candidates: readonly RefillCandidate[], open: readonly TaskCategory[] = []): RefillCandidate[] {
  const window = new Set(open.slice(0, LOOK_AHEAD));
  const rows = candidates.map((c, i) => {
    const category = c.category ?? classifyCategory({ title: c.topic, section: c.ref });
    const tier = c.source === "plan" ? 3 : c.source === "waiting" ? 0 : window.size && !window.has(category) ? 2 : 1;
    return { c: { ...c, category }, i, tier };
  });
  return rows.sort((a, b) => a.tier - b.tier || categoryRank(a.c.category) - categoryRank(b.c.category) || a.i - b.i).map((r) => r.c);
}

/** Whether a topic was already asked or researched (waiting, from the library, or done in the last 30 days). */
function taken(topic: string, done: readonly TakenTopic[], now: number): boolean {
  const since = now - REFILL.doneDays * 86_400_000;
  return done.some((d) => (d.doneAt === undefined || d.doneAt >= since) && sameTask(d.topic, topic));
}

/**
 * The refill's decision: how many prompts to make now and which topics, and the state after the check.
 *
 * @param p.waiting - Prompts waiting in the queue now (not paused).
 * @param p.state - The refill state.
 * @param p.now - The time now (ms).
 * @param p.candidates - The topics in order (work list, waiting work, proposed topics, then the plan prompt).
 * @param p.taken - Topics already asked or researched.
 * @param p.queueOn - Whether the agents take research (off: nothing is made).
 * @param p.openCategories - The open categories in order: the topics are served by category with a look-ahead ({@link orderCandidates}).
 * @returns The topics to make prompts for (at most enough to reach {@link REFILL.fill}, within the daily cap) and the new state.
 */
export function refillPlan(p: { waiting: number; state: RefillState; now: number; candidates: readonly RefillCandidate[]; taken: readonly TakenTopic[]; queueOn: boolean; openCategories?: readonly TaskCategory[] }): { add: RefillCandidate[]; state: RefillState } {
  const day = dayOf(p.now);
  const s: RefillState = { ...p.state, day, addedToday: p.state.day === day ? p.state.addedToday : 0, lastCheckAt: p.now };
  if (!s.on || !p.queueOn || p.waiting >= REFILL.low) return { add: [], state: s };
  const room = Math.min(REFILL.fill - p.waiting, REFILL.dailyCap - s.addedToday);
  const add: RefillCandidate[] = [];
  const seen: TakenTopic[] = [...p.taken];
  for (const c of orderCandidates(p.candidates, p.openCategories)) {
    if (add.length >= room) break;
    // The "what to research next" prompt only when nothing else is left to research.
    if (c.source === "plan" && add.length) continue;
    if (taken(c.topic, seen, p.now)) continue;
    add.push(c);
    seen.push({ topic: c.topic });
  }
  return { add, state: { ...s, addedToday: s.addedToday + add.length } };
}
