/**
 * "Copy many for Gemini" (Roee, 5.12): many tasks as ONE batch prompt on the clipboard, mixing kinds: design tasks,
 * research (normal and deep) and Gemini code tasks, like the research batch (packages/core/src/research-batch.ts) but
 * for everything Gemini takes. Each kind present brings its rules once per copy, then each item is
 * `## KesherAI#<id> <kind>: <title>` with its `Title:`, `task_id:` and brief, and each kind's own ending sends the result
 * back its own way (design: kesher_submit_design; research: kesher_submit_research; code: kesher_submit_code). A long batch
 * is split into several copies ("copy 1 of 3"), each complete on its own. Anything private is held back. Pure: no I/O, no
 * clock; the PC's service (core gemini-batch.ts) feeds it with the prompts the single-task paths already build.
 */
import { DESIGN_ID_LINE } from "./design-agents.js";
import { TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";
import { BATCH_ID, BATCH_KINDS, batchKey, type BatchKind, type BatchSelection } from "./gemini-batch-request.js";
import { batchClaimSteps } from "./gemini-batch-claim.js";

export { BATCH_ID, BATCH_KEY, BATCH_KINDS, batchKey, parseBatchRequest, type BatchKind, type BatchScope, type BatchSelection } from "./gemini-batch-request.js";

/** Limits of one copy. */
export const GEMINI_BATCH = {
  /** The default most items in one copy (Roee, 6.12: ten in one copy, was 4); the owner's `perCopy` setting overrides it. */
  maxItems: 10,
  /** The hard top of one copy's size (the rules, the briefs and the endings); the owner's budget ({@link GeminiBatchLimits.copyChars}) is at most this. */
  maxChars: 60_000,
  /**
   * The default size budget of one copy (7.12: Gemini's message box cut a 26,000-character batch at ~7,500). A copy is split
   * so it stays within this; a single task bigger than it goes alone, never cut to fit. The owner changes it in Settings.
   */
  copyChars: 7_000,
  /**
   * The most characters of one design item's own brief in a batch (6.12: the full briefs split a selection of 10 into several
   * copies). The shared design rules go once per copy; each item keeps its screen, what to change, the start of why, and its
   * board pictures. The full brief stays on the task.
   */
  designItemChars: 2_500,
  /** The smallest budget a copy may be given (a copy below it would hold little more than its header). */
  minChars: 2_000,
  /** How long a sent item whose answer cannot be seen any more (it left its source) still holds a slot, unless marked done. */
  inFlightHours: 48,
} as const;

/**
 * The rule for step 2 of a Deep Research (Roee, 9.12): the finished report goes to KesherAI from a REGULAR Gemini chat
 * that has the KesherAI connector on, never from the Deep Research chat itself (Google blocks connectors there, so the
 * submit call would fail or the report would only stay in that chat).
 */
export const DEEP_STEP2_RULE = "Step 2 goes through a regular Gemini chat with the KesherAI connector on, not the Deep Research chat (Google blocks the connector there): paste the finished report into the regular chat and submit it from there.";

/** The connector tools each kind goes back through. */
export const BATCH_SUBMIT_TOOL: Record<BatchKind, string> = { design: "kesher_submit_design", research: "kesher_submit_research", deep: "kesher_submit_research", code: "kesher_submit_code" };

/** The limits of what goes to Gemini (the owner's own caps, raised in the card or in Settings). */
export interface GeminiBatchLimits {
  /** The most items in progress at Gemini at once (sent, answer not back yet). */
  maxInFlight: number;
  /** The most items in one copy. */
  perCopy: number;
  /** The most characters in one copy (the size budget, 7.12): a longer selection splits into more copies. */
  copyChars: number;
}

/** The defaults and the allowed range of {@link GeminiBatchLimits}. */
export const GEMINI_BATCH_LIMITS = {
  defaults: { maxInFlight: 10, perCopy: GEMINI_BATCH.maxItems, copyChars: GEMINI_BATCH.copyChars } as GeminiBatchLimits,
  maxInFlight: { min: 1, max: 100 },
  perCopy: { min: 1, max: 12 },
  copyChars: { min: GEMINI_BATCH.minChars, max: GEMINI_BATCH.maxChars },
} as const;

/**
 * Checks limits from untrusted input (the settings route): whole numbers inside the range, the rest keeps `base`.
 *
 * @param x - The parsed JSON.
 * @param base - The current limits.
 * @returns The limits.
 */
export function cleanBatchLimits(x: unknown, base: GeminiBatchLimits = GEMINI_BATCH_LIMITS.defaults): GeminiBatchLimits {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const pick = (v: unknown, r: { min: number; max: number }, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(r.min, Math.min(r.max, Math.floor(v))) : d);
  return {
    maxInFlight: pick(o.maxInFlight, GEMINI_BATCH_LIMITS.maxInFlight, base.maxInFlight),
    perCopy: pick(o.perCopy, GEMINI_BATCH_LIMITS.perCopy, base.perCopy),
    // Saved limits from before 7.12 have no budget: they get the default.
    copyChars: pick(o.copyChars, GEMINI_BATCH_LIMITS.copyChars, base.copyChars ?? GEMINI_BATCH.copyChars),
  };
}

/**
 * How many items may still be sent now, and which of the wanted ones fit.
 *
 * @param keys - The wanted item keys, in order.
 * @param rows - The list.
 * @param max - The in-flight cap.
 * @returns The free slots, the keys that fit (items already in progress cost nothing) and how many were left out.
 */
export function fitSlots(keys: readonly string[], rows: readonly GeminiBatchRow[], max: number): { free: number; fit: string[]; over: number } {
  const used = rows.filter((r) => r.state === "sent").length;
  const sent = new Set(rows.filter((r) => r.state === "sent").map((r) => r.key));
  const free = Math.max(0, max - used);
  const fit: string[] = [];
  let left = free;
  for (const k of keys) {
    if (sent.has(k)) fit.push(k);
    else if (left > 0) {
      fit.push(k);
      left--;
    }
  }
  return { free, fit, over: keys.length - fit.length };
}

/** The pseudo category of designs sent back with a note. */
export const REVISION_CATEGORY = "rev";

/** One item as the list shows it (no prompt text: that is built when copying). */
export interface GeminiBatchRow {
  /** `<kind>:<id>` ({@link batchKey}). */
  key: string;
  kind: BatchKind;
  id: string;
  /** The screen, topic or task title, without its `KesherAI…#<id>` prefix. */
  title: string;
  /** A task category id, {@link REVISION_CATEGORY}, or "" when the task has none. */
  category: string;
  /** The one state model: "waiting" (not sent) → "sent" (in progress at Gemini, since `sentAt`) → done or returned; an item whose answer arrives leaves the list by itself. */
  state: "waiting" | "sent";
  /** When it was copied / sent (ISO time), while it is "sent". */
  sentAt?: string;
  /** The handshake (gemini-batch-claim.ts): "claimed" by Gemini, or copied and "unconfirmed" (a "waiting" one was copied but never claimed). */
  claim?: "claimed" | "unconfirmed";
  /** True when the prompt holds something private: it is never copied. */
  held?: boolean;
  /** The prompt's size in characters. */
  chars: number;
}

/** One copy of a batch. */
export interface GeminiBatchCopy {
  /** 1-based place and the number of copies. */
  index: number;
  total: number;
  text: string;
  /** The item keys this copy asks for. */
  ids: string[];
  chars: number;
  /** The copy's id Gemini claims with (`<stamp>-<index>`), when the build had a stamp. */
  copyId?: string;
  /** True when this copy is bigger than the size budget: one task (or the rules) alone did not fit, and nothing was cut. */
  over?: true;
  /** How Gemini gets the whole copy when `text` is only the short prompt (gemini-batch-remote.ts): its connector or a link. */
  via?: "connector" | "link";
  /** The whole copy's size and its parts, when it is fetched (`via`). */
  fullChars?: number;
  parts?: number;
}

/** One item to build: its kind, id, the title it is sent back under, and its own prompt (without the kind's rules). */
export interface GeminiBatchItem {
  kind: BatchKind;
  id: string;
  title: string;
  prompt: string;
}

const MARKS = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const oneLine = (s: string): string => s.replace(MARKS, "").replace(/\s+/g, " ").trim();
const PREFIX = /^KesherAI(?:-[A-Z])?#\S+\s*/;

/** @returns The tag of an item in a batch: `KesherAI#<id>`. */
export function batchTag(id: string): string {
  return `KesherAI#${id}`;
}

/** @returns The title without its `KesherAI…#<id>` prefix, on one line. */
export function batchLabel(title: string): string {
  return oneLine(title.replace(PREFIX, "")) || oneLine(title);
}

/** @returns The heading line of one item: `KesherAI#<id> <kind>: <title>`. */
export function batchHeading(kind: BatchKind, id: string, title: string): string {
  return `${batchTag(id)} ${kind}: ${batchLabel(title).slice(0, 120)}`;
}

/**
 * The category's short name for a row (Hebrew or English).
 *
 * @param c - The row's category.
 * @param he - True for Hebrew.
 */
export function batchCategoryName(c: string, he: boolean): string {
  if (c === REVISION_CATEGORY) return he ? "הוחזר עם הערה" : "Sent back with a note";
  const n = TASK_CATEGORY_NAMES[c as TaskCategory];
  return n ? (he ? n.he : n.en) : he ? "ללא קטגוריה" : "No category";
}

/**
 * The kind's name for a button or chip.
 *
 * @param k - The kind.
 * @param he - True for Hebrew.
 */
export function batchKindName(k: BatchKind, he: boolean): string {
  return { design: he ? "עיצוב" : "Design", research: he ? "מחקר" : "Research", deep: he ? "מחקר מעמיק" : "Deep Research", code: he ? "קוד Gemini" : "Gemini code" }[k];
}

/**
 * The rows a bulk copy takes. Held rows are never taken. Ticked keys win and keep the list's order; otherwise the kinds
 * filter applies, then "category" takes those of one category and "all" / "waiting" every item not sent yet.
 *
 * @param rows - The list, in queue order.
 * @param sel - What the owner chose.
 */
export function selectBatchRows(rows: readonly GeminiBatchRow[], sel: BatchSelection): GeminiBatchRow[] {
  const ok = rows.filter((r) => !r.held);
  if (sel.ids?.length) {
    const want = new Set(sel.ids);
    return ok.filter((r) => want.has(r.key));
  }
  // Without explicit keys only items that are not sent yet are taken: what is in progress at Gemini is never asked twice.
  const kinds = (sel.kinds?.length ? ok.filter((r) => sel.kinds!.includes(r.kind)) : ok).filter((r) => r.state === "waiting");
  if (sel.scope === "category") return kinds.filter((r) => r.category === (sel.category ?? ""));
  return kinds;
}

/** The final line every ending asks for. */
const closing = (items: ReadonlyArray<{ id: string }>): string => `- Finish with one line: "Sent: <the tags that went, e.g. ${items.map((i) => batchTag(i.id)).slice(0, 2).join(" ")}>. Not sent: <the tags that did not, or none>."`;

/**
 * The design ending: send each design back with its own call, retry once, keep the design in the chat when there is no tool
 * (the PC's reader saves it from there).
 *
 * @param items - The designs of this copy, in order.
 */
export function designBatchEnding(items: ReadonlyArray<{ id: string }>): string {
  const many = items.length > 1;
  return [
    "Delivery of the design tasks:",
    `- Send ${many ? "each design" : "the design"} with the KesherAI connector's ${BATCH_SUBMIT_TOOL.design} tool, once per variant${many ? ", separate calls per design (never merge two designs)" : ""}. Its title must be exactly the "Title" line given under ${many ? "its" : "the"} heading and its task_id exactly the "task_id" given there.`,
    `- If a call fails, try it once more. If you have no tool access, write ${many ? "each design" : "the design"} in this chat instead: the Title line, then the line "${DESIGN_ID_LINE} <task_id>", then 3-6 lines of notes, then one complete \`\`\`html block per variant (inline CSS only).`,
    closing(items),
  ].join("\n");
}

/**
 * The code ending: one diff per task, its own call with its task_id, one retry with the refusal's reason.
 *
 * @param items - The code tasks of this copy, in order.
 */
export function codeBatchEnding(items: ReadonlyArray<{ id: string }>): string {
  const many = items.length > 1;
  return [
    "Delivery of the code tasks:",
    `- For ${many ? "each task" : "the task"} write ONE unified diff in git format (nothing else around it) and send it with the KesherAI connector's ${BATCH_SUBMIT_TOOL.code} tool: task_id exactly the "task_id" given under ${many ? "its" : "the"} heading, diff = the whole diff${many ? ". One call per task; never merge two tasks into one diff" : ""}.`,
    "- If the tool answers with a reason, fix exactly that and send once more.",
    closing(items),
  ].join("\n");
}

/** What a kind adds to a copy: its rules (once per copy) and its ending (given the kind's items of that copy). */
export interface GeminiBatchKindText {
  rules: string;
  ending: (items: ReadonlyArray<GeminiBatchItem>) => string;
}

/** The names of the kinds in the order the sections of a copy appear. */
const KIND_ORDER = BATCH_KINDS;

/**
 * The one line a copy carries instead of the rules when the owner set up a Gem with {@link geminiGemInstructions} (7.12):
 * the rules live in the Gem's instructions, so each copy is only this line and its tasks.
 */
export const GEM_POINTER = "Follow the rules in this Gem's KesherAI instructions (design, code and research rules); they are not repeated here.";

/**
 * The shared rules of every kind as one text to paste ONCE into a Gemini Gem's instructions (7.12: the design rules alone
 * are ~6,400 characters, so a batch with them never fit Gemini's message box). Each kind's rules come under its own
 * heading; a kind without rules is left out.
 *
 * @param kinds - The kinds' rules (the same ones a batch would carry).
 * @returns The instructions text, or "" when no kind has rules.
 */
export function geminiGemInstructions(kinds: Partial<Record<BatchKind, Pick<GeminiBatchKindText, "rules">>>): string {
  const parts = KIND_ORDER.flatMap((k) => (kinds[k]?.rules.trim() ? [`## Rules for the KesherAI ${k} tasks`, kinds[k]!.rules.trim(), ""] : []));
  if (!parts.length) return "";
  return [
    "You do tasks for KesherAI, sent in batches. Each batch message (or uploaded .txt file) names its tasks; do every task fully and separately, and follow the rules of its kind below. Each batch's own steps (claim, delivery) win over these when they differ.",
    "",
    ...parts,
  ].join("\n").trimEnd();
}

/**
 * A short fingerprint of a text (FNV-1a, 32 bits, base 36), so the PC can tell when the Gem instructions changed since the
 * owner pasted them. Not a security hash.
 *
 * @param text - The text.
 */
export function textFingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}-${text.length.toString(36)}`;
}

function copyText(items: readonly GeminiBatchItem[], kinds: Partial<Record<BatchKind, GeminiBatchKindText>>, index: number, total: number, stamp?: string, gem = false): string {
  const tags = items.map((i) => batchTag(i.id)).join(" ");
  const part = total > 1 ? ` (copy ${index} of ${total})` : "";
  const present = KIND_ORDER.filter((k) => items.some((i) => i.kind === k));
  const names = present.join(", ");
  // With a Gem set up the rules are in its instructions: one pointer line instead of the whole block.
  const rules = gem ? (present.some((k) => kinds[k]?.rules.trim()) ? [GEM_POINTER, ""] : []) : present.flatMap((k) => (kinds[k]?.rules.trim() ? [`Rules for the ${k} tasks below (given once):`, kinds[k]!.rules.trim(), ""] : []));
  const endings = present.flatMap((k) => {
    const e = kinds[k]?.ending(items.filter((i) => i.kind === k)).trim();
    return e ? [e, ""] : [];
  });
  return [
    `KesherAI batch ${tags}${part}`,
    "",
    `${items.length} task${items.length > 1 ? "s" : ""} for KesherAI (${names})${total > 1 ? `; this is copy ${index} of ${total} of one batch, the other copies come in this chat: do only the tasks below` : ""}. Do every task fully and separately: no merging, no shortening, no placeholder results. Each task has its own heading, Title and task_id; send each back as its kind's delivery section at the end says.`,
    "",
    // The handshake goes first: Gemini claims before it answers, so two chats never do the same task.
    ...(stamp ? [batchClaimSteps(`${stamp}-${index}`, items.map((i) => batchKey(i.kind, i.id))), ""] : []),
    ...rules,
    ...items.flatMap((i, n) => [`${n + 1}. ## ${batchHeading(i.kind, i.id, i.title)}`, `Title: ${oneLine(i.title)}`, `task_id: ${i.id}`, i.prompt.trim(), ""]),
    ...endings,
  ].join("\n").trimEnd();
}

/** The line a shortened design brief carries where its text was cut. */
export const SHORTENED_MARK = "\n[… shortened for the batch; the full brief stays on the task in KesherAI]";

/**
 * One design item's brief, shortened for a batch: the shared rules are already given once per copy, so the item keeps its
 * essentials. The head (screen, what to change, then why) is cut at the end, and the board pictures block at its end (the
 * current board or "No board exists", `designTaskPrompt`) is always kept whole.
 *
 * @param prompt - The item's own brief (design-agents.ts `designTaskPrompt`).
 * @param max - The most characters (default {@link GEMINI_BATCH.designItemChars}).
 * @returns The brief, unchanged when it already fits.
 */
export function shortDesignBrief(prompt: string, max: number = GEMINI_BATCH.designItemChars): string {
  const p = prompt.trim();
  if (p.length <= max) return p;
  const cut = Math.max(p.lastIndexOf("\n\nThe current board"), p.lastIndexOf("\n\nNo board exists"));
  const tail = cut > 0 ? p.slice(cut) : "";
  const body = cut > 0 ? p.slice(0, cut) : p;
  let head = body.slice(0, Math.max(200, max - tail.length - SHORTENED_MARK.length)).trimEnd();
  // Never leave half of a surrogate pair (an emoji) at the cut.
  if (/[\ud800-\udbff]$/.test(head)) head = head.slice(0, -1);
  return `${head}${SHORTENED_MARK}${tail}`;
}

/** What {@link buildGeminiBatches} needs. */
export interface GeminiBatchOptions {
  /** The rules and ending of each kind present. */
  kinds: Partial<Record<BatchKind, GeminiBatchKindText>>;
  maxItems?: number;
  maxChars?: number;
  /** The most characters of one design item's brief (default {@link GEMINI_BATCH.designItemChars}); see {@link shortDesignBrief}. */
  designItemChars?: number;
  /** The privacy scan: true when a text holds something private. */
  leaks?: (text: string) => boolean;
  /** A short stamp (`[a-z0-9]{1,16}`, e.g. the time in base 36): each copy gets the id `<stamp>-<index>` and the claim steps (gemini-batch-claim.ts). */
  stamp?: string;
  /** True when the owner set up a Gem with the rules ({@link geminiGemInstructions}): copies carry {@link GEM_POINTER} instead of the rules. */
  gem?: boolean;
}

/** The result: the copies, and the keys held back (private text or an id the prompt cannot carry). */
export interface GeminiBatchResult {
  copies: GeminiBatchCopy[];
  held: string[];
}

/**
 * The batch prompt, split into copies. An item goes in the first copy that still has room (by count and by the size
 * budget, default {@link GEMINI_BATCH.copyChars}); one bigger than the budget goes alone, whole (never cut to fit), and its
 * copy says so with `over`. Design briefs are shortened first ({@link shortDesignBrief}), so the count, not the
 * size, decides the split. Every usable item lands in exactly one copy (none is left out silently). Items whose text is private are held back; when a kind's rules are private nothing is
 * built (an error, never a half copy).
 *
 * @param items - The items, in the order Gemini should do them.
 * @param o - The kinds' rules and endings and the limits.
 * @throws When the shared rules hold something private.
 */
export function buildGeminiBatches(items: readonly GeminiBatchItem[], o: GeminiBatchOptions): GeminiBatchResult {
  for (const k of KIND_ORDER) if (o.leaks?.(o.kinds[k]?.rules ?? "")) throw new Error("The rules hold something private; nothing was copied.");
  const maxItems = Math.max(1, Math.min(o.maxItems ?? GEMINI_BATCH.maxItems, GEMINI_BATCH_LIMITS.perCopy.max));
  const maxChars = Math.max(GEMINI_BATCH.minChars, Math.min(GEMINI_BATCH.maxChars, o.maxChars ?? GEMINI_BATCH.copyChars));
  const held: string[] = [];
  const seen = new Set<string>();
  const usable: GeminiBatchItem[] = [];
  for (const i of items) {
    const key = batchKey(i.kind, i.id);
    if (!BATCH_ID.test(i.id) || seen.has(key)) continue;
    seen.add(key);
    if (o.leaks?.(`${i.title}\n${i.prompt}`)) held.push(key);
    // A design item keeps its essentials (its rules come once per copy), so a selection of ten fits one copy.
    else usable.push(i.kind === "design" ? { ...i, prompt: shortDesignBrief(i.prompt, o.designItemChars) } : i);
  }
  const groups: GeminiBatchItem[][] = [];
  let cur: GeminiBatchItem[] = [];
  for (const i of usable) {
    const next = [...cur, i];
    if (cur.length && (next.length > maxItems || copyText(next, o.kinds, 99, 99, o.stamp, o.gem).length > maxChars)) {
      groups.push(cur);
      cur = [i];
    } else cur = next;
  }
  if (cur.length) groups.push(cur);
  const copies = groups.map((g, n): GeminiBatchCopy => {
    const text = copyText(g, o.kinds, n + 1, groups.length, o.stamp, o.gem);
    return { index: n + 1, total: groups.length, text, ids: g.map((i) => batchKey(i.kind, i.id)), chars: text.length, ...(o.stamp ? { copyId: `${o.stamp}-${n + 1}` } : {}), ...(text.length > maxChars ? { over: true } : {}) };
  });
  if (copies.some((c) => o.leaks?.(c.text))) throw new Error("A copy holds something private; nothing was copied.");
  return { copies, held };
}
