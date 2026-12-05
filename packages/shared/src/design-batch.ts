/**
 * Bulk copy of design tasks for Gemini (Roee, 5.12): many design tasks as ONE batch prompt on the clipboard, like the
 * research batch (packages/core/src/research-batch.ts) but for designs. The shared rules (KesherAI's style, sizes, RTL,
 * the in-chat view, the page rules) go once per copy, then each design as `## KesherAI#<id> design: <screen>` with its
 * brief, and one ending that sends each design back through `kesher_submit_design` with its exact title and `task_id`.
 * A long batch is split into several copies ("copy 1 of 3"), each complete and usable on its own. Anything private is
 * held back (the same scan as the outbox). Pure: no I/O, no clock; the PC's service (core design-batch.ts) feeds it.
 */
import { DESIGN_ID_LINE } from "./design-agents.js";
import { DESIGN_ID, type DesignBatchSelection } from "./design-batch-request.js";

import { TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";
import type { AgentPromptItem } from "./research-agents.js";

export { DESIGN_ID, parseDesignBatchRequest, type DesignBatchScope, type DesignBatchSelection } from "./design-batch-request.js";

/** Limits of one copy. */
export const DESIGN_BATCH = {
  /** The most designs in one copy (each answer is a whole page, so Gemini's reply must stay within its limit). */
  maxItems: 4,
  /** The most characters in one copy (the rules, the briefs and the ending). */
  maxChars: 26_000,
  /** The shortest a copy may be told to be (below this the rules alone would not fit). */
  minChars: 9_000,
} as const;

/** The tool the designs go back through (docs/GEMINI_MCP.md, "Designs"). */
export const DESIGN_SUBMIT_TOOL = "kesher_submit_design";

/** The pseudo category of designs sent back with a note. */
export const REVISION_CATEGORY = "rev";

/** One design as the list shows it (no prompt text: that is built when copying). */
export interface DesignBatchRow {
  id: string;
  screen: string;
  /** A task category id, {@link REVISION_CATEGORY}, or "" when the task has none. */
  category: string;
  /** "waiting": never copied; "asked": copied before (ISO time in `askedAt`). */
  state: "waiting" | "asked";
  askedAt?: string;
  /** True when the prompt holds something private: it is never copied. */
  held?: boolean;
  /** The prompt's size in characters. */
  chars: number;
}

/** One copy of a batch. */
export interface DesignBatchCopy {
  /** 1-based place and the number of copies. */
  index: number;
  total: number;
  text: string;
  /** The design ids this copy asks for. */
  ids: string[];
  chars: number;
}

const MARKS = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const oneLine = (s: string): string => s.replace(MARKS, "").replace(/\s+/g, " ").trim();

/** @returns The tag of a design in a batch: `KesherAI#<id>`. */
export function designBatchTag(id: string): string {
  return `KesherAI#${id}`;
}

/** @returns The heading line of one design: `KesherAI#<id> design: <screen>`. */
export function designBatchHeading(id: string, screen: string): string {
  return `${designBatchTag(id)} design: ${oneLine(screen).slice(0, 120)}`;
}

/**
 * The category's short name for a row (Hebrew or English).
 *
 * @param c - The row's category.
 * @param he - True for Hebrew.
 */
export function designCategoryName(c: string, he: boolean): string {
  if (c === REVISION_CATEGORY) return he ? "הוחזר עם הערה" : "Sent back with a note";
  const n = TASK_CATEGORY_NAMES[c as TaskCategory];
  return n ? (he ? n.he : n.en) : he ? "ללא קטגוריה" : "No category";
}

/**
 * The rows a bulk copy takes. Held rows are never taken. Ticked ids win and keep the list's order; otherwise "waiting"
 * takes the rows never copied, "category" those of one category and "all" every row.
 *
 * @param rows - The list, in queue order.
 * @param sel - What the owner chose.
 */
export function selectDesignRows(rows: readonly DesignBatchRow[], sel: DesignBatchSelection): DesignBatchRow[] {
  const ok = rows.filter((r) => !r.held);
  if (sel.ids?.length) {
    const want = new Set(sel.ids);
    return ok.filter((r) => want.has(r.id));
  }
  if (sel.scope === "waiting") return ok.filter((r) => r.state === "waiting");
  if (sel.scope === "category") return ok.filter((r) => r.category === (sel.category ?? ""));
  return ok;
}

/**
 * The ending shared by every copy: send each design back with its own call, retry once, keep the design in the chat when
 * there is no tool (the PC's reader saves it from there), and close with one line that says which ids went.
 *
 * @param items - The designs of this copy, in order.
 */
export function designBatchEnding(items: ReadonlyArray<Pick<AgentPromptItem, "id" | "title">>): string {
  const many = items.length > 1;
  return [
    "Delivery (do this last):",
    `- Send ${many ? "each design" : "the design"} with the KesherAI connector's ${DESIGN_SUBMIT_TOOL} tool, once per variant${many ? ", separate calls per design (never merge two designs)" : ""}. Its title must be exactly the "Title" line given under ${many ? "its" : "the"} heading and its task_id exactly the "task_id" given there.`,
    `- If a call fails, try it once more. If you have no tool access, write ${many ? "each design" : "the design"} in this chat instead: the Title line, then the line "${DESIGN_ID_LINE} <task_id>", then 3-6 lines of notes, then one complete \`\`\`html block per variant (inline CSS only).`,
    `- Finish with one line: "Sent: <the tags that went, e.g. ${items.map((i) => designBatchTag(i.id)).slice(0, 2).join(" ")}>. Not sent: <the tags that did not, or none>."`,
  ].join("\n");
}

/** The text of one copy. */
function copyText(items: readonly AgentPromptItem[], rules: string, index: number, total: number): string {
  const tags = items.map((i) => designBatchTag(i.id)).join(" ");
  const part = total > 1 ? ` (copy ${index} of ${total})` : "";
  return [
    `KesherAI design batch ${tags}${part}`,
    "",
    `${items.length} design task${items.length > 1 ? "s" : ""} for KesherAI${total > 1 ? `; this is copy ${index} of ${total} of one batch, the other copies come in this chat: design only the tasks below` : ""}. Design every task fully and separately: no merging, no shortening, no placeholder pages.`,
    "",
    "Rules for EVERY design below (they are given once):",
    rules.trim(),
    "",
    ...items.flatMap((i, n) => [
      `${n + 1}. ## ${designBatchHeading(i.id, i.title.replace(/^KesherAI-D#\S+\s*/, ""))}`,
      `Title: ${oneLine(i.title)}`,
      `task_id: ${i.id}`,
      i.prompt.trim(),
      "",
    ]),
    designBatchEnding(items),
  ].join("\n");
}

/** What {@link buildDesignBatches} needs. */
export interface DesignBatchOptions {
  /** The shared design rules ({@link designRules}); sent once per copy. */
  rules: string;
  maxItems?: number;
  maxChars?: number;
  /** The privacy scan: true when a text holds something private. */
  leaks?: (text: string) => boolean;
}

/** The result: the copies, and the ids held back (private text or an id the prompt cannot carry). */
export interface DesignBatchResult {
  copies: DesignBatchCopy[];
  held: string[];
}

/**
 * The batch prompt, split into copies. A design goes in the first copy that still has room (by count and by size); one
 * bigger than a copy goes alone. Designs whose text is private are held back; when the rules themselves are private
 * nothing is built (an error, never a half copy).
 *
 * @param items - The designs, in the order Gemini should do them (the queue's order).
 * @param o - The rules and the limits.
 * @throws When the shared rules hold something private.
 */
export function buildDesignBatches(items: readonly AgentPromptItem[], o: DesignBatchOptions): DesignBatchResult {
  if (o.leaks?.(o.rules)) throw new Error("The design rules hold something private; nothing was copied.");
  const maxItems = Math.max(1, Math.min(o.maxItems ?? DESIGN_BATCH.maxItems, 12));
  const maxChars = Math.max(DESIGN_BATCH.minChars, o.maxChars ?? DESIGN_BATCH.maxChars);
  const held: string[] = [];
  const seen = new Set<string>();
  const usable: AgentPromptItem[] = [];
  for (const i of items) {
    if (!DESIGN_ID.test(i.id) || seen.has(i.id)) continue;
    seen.add(i.id);
    if (o.leaks?.(`${i.title}\n${i.prompt}`)) held.push(i.id);
    else usable.push(i);
  }
  const groups: AgentPromptItem[][] = [];
  let cur: AgentPromptItem[] = [];
  for (const i of usable) {
    const next = [...cur, i];
    if (cur.length && (next.length > maxItems || copyText(next, o.rules, 9, 9).length > maxChars)) {
      groups.push(cur);
      cur = [i];
    } else cur = next;
  }
  if (cur.length) groups.push(cur);
  const copies = groups.map((g, n): DesignBatchCopy => {
    const text = copyText(g, o.rules, n + 1, groups.length);
    return { index: n + 1, total: groups.length, text, ids: g.map((i) => i.id), chars: text.length };
  });
  const bad = copies.find((c) => o.leaks?.(c.text));
  if (bad) throw new Error("A copy holds something private; nothing was copied.");
  return { copies, held };
}
