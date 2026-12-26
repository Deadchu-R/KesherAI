/**
 * What is needed from the owner (Roee, 25.12): one list, by category, of what waits for them and why, apart from what
 * is already built and only has to be marked done. The "Waiting for you" count is this list's length. Pure (no I/O).
 */
import type { TaskCategory } from "./task-category.js";

/** Why something needs the owner. */
export type NeedReason = "decision" | "login" | "pc" | "approval";

/** One thing that waits: a work-list item (`w-…`) or a board task. */
export interface NeedEntry {
  id: string;
  category: string;
  name: string;
  /** Absent: built, only to be marked done. */
  why?: NeedReason;
}

/** The list, both halves in category order. */
export interface NeedsYou {
  needsYou: Array<NeedEntry & { why: NeedReason }>;
  built: NeedEntry[];
}

// Each pattern wants the wording of a need: many items only describe sign-in pages, approval cards or choices.
const LOGIN = /(?:needs?|waits? (?:for|on)|waiting for) (?:roee to |the owner to |roee'?s |the owner'?s )?(?:an? |the |your |his )?(?:[\w-]+ ){0,2}?(?:account|sign-?in|log-?in|api key|password|oauth client)|needs roee to sign in|roee:? (?:sign|log) ?in|(?:try|once roee) (?:google )?sign(?:s| |-)?in/i;
const APPROVAL = /(?:needs?|waits? (?:for|on)|waiting for) (?:roee'?s |the owner'?s |your )?(?:an? |the )?(?:(?:design )?board )?(?:approval|a download)|(?:design )?board (?:waits for|needs) approval|needs a download|not approved yet|(?:until roee|needs roee to) approves?|waits for roee \((?:ok for|the [\w ]*dependency)|לאישור/i;
/** "Waits for Roee (a run on his PC)": he is waited for, to do it on a real machine. */
const HIS_RUN = /waits? for (?:roee|the owner) \([^)]*\b(?:run|check|test|testing|benchmark|measure\w*|pc|phone|device|laptop|real)\b/i;
const DECISION = /roee'?s (?:choice|decision|call)|(?:needs?|waits? (?:for|on)|waiting for) (?:roee|the owner|a decision|your decision)(?!'?s? (?:pc|phone|device|check|approval))|roee (?:to )?(?:decides?|chooses?|picks?)|owner decision|decide first|להחלטת/i;
const PC = /no (?:\w+ )?(?:live|phone|pc|device|app) checks?|no check in the app|not (?:yet )?(?:run|tested|checked|seen|measured|tried|verified)|waiting for (?:a |an |the )?(?:[\w-]+ ){0,3}?(?:check|measurement|test|device|phone|pc)|(?:needs|waits? (?:for|on)) (?:a |the )?(?:real )?(?:phone|device|pc|check)|needs? a (?:real |quick )?(?:look|check|run)|(?:check|look|test|measure|run|try|read|verify)\w*\b[^.;]{0,60}\b(?:on|in) (?:a |an |the |his |roee'?s )?(?:real )?(?:pc|phone|device|watch|mac|laptop|unity|unreal|godot|blender)\b|real[- ](?:device|world|export|sleep)[^.;]{0,30}(?:check|test)|live check|to be checked|⬜ (?:check|roee|measure|open|try|run)|(?:\bleft|still open|still missing|missing)\s*:[^.]{0,200}\b(?:check|look|try|measure|hear|roee|pc|phone|device)|when convenient|at the weekend|לבדוק|בדיקה/i;
/** A one-time step whose day is over: nothing is left to do. */
const PASSED = /date has passed; no code/i;
/** A first line that is itself a check on a real machine. */
const CHECK_FIRST = /^(?:[\d.]+ )?(?:cat \S+ (?:– \S+ )?)?(?:\[[SML]\]\s*|\([SML]\)\s*|[SML][:,]?\s+)?(?:check\b|measure\b|confirm\b|when the pc is back|on the pc\b)|\bon roee'?s (?:pc|phone)\b|\bpc only\b/i;

/**
 * Why a waiting item needs the owner. Undefined for a 🟨 item that names no check or other need, and for a one-time
 * step whose day passed: they only have to be marked done.
 *
 * @param item - Its status mark and text.
 * @param partial - It is marked 🟨.
 */
export function needReason(item: { status: string; text: string }, partial: boolean): NeedReason | undefined {
  const t = item.text;
  if (PASSED.test(t)) return undefined;
  if (LOGIN.test(t)) return "login";
  if (HIS_RUN.test(t)) return "pc";
  if (APPROVAL.test(t)) return "approval";
  if (DECISION.test(t)) return "decision";
  if (PC.test(t) || CHECK_FIRST.test(t.split("\n")[0] ?? "")) return "pc";
  if (item.status === "roee" || item.status === "paused") return "decision";
  return partial ? undefined : "pc";
}

/**
 * The list from the waiting work-list items and the board tasks that wait for the owner (an approval, or a run held for
 * an install or the network). An item such a held task names is not listed a second time.
 *
 * @param items - The items no task covers (work-estimate.ts `uncoveredItems`).
 * @param tasks - The board's tasks.
 * @param rank - A category's place.
 */
export function needsYouList(
  items: ReadonlyArray<{ id: string; category: TaskCategory; name: string; text: string; waits: boolean; why?: NeedReason }>,
  tasks: ReadonlyArray<{ id: string; status: string; title?: string; goal?: string; note?: string; category?: string; waitsForOwner?: boolean }>,
  rank: (category: string) => number,
): NeedsYou {
  const held = tasks.filter((t) => t.waitsForOwner && (t.status === "failed" || t.status === "partial"));
  const heldText = held.map((t) => `${t.goal ?? ""}\n${t.note ?? ""}`);
  const entries: NeedEntry[] = [
    ...[...held, ...tasks.filter((t) => t.status === "needs-approval")].map((t) => ({ id: t.id, category: t.category ?? "other", name: t.title || t.id, why: "approval" as const })),
    ...items
      .filter((i) => i.waits && !heldText.some((h) => h.includes(i.id)))
      .map((i) => ({ id: i.id, category: i.category, name: i.name || i.text.slice(0, 80), ...(i.why ? { why: i.why } : {}) })),
  ].sort((a, b) => rank(a.category) - rank(b.category));
  return {
    needsYou: entries.filter((e): e is NeedEntry & { why: NeedReason } => e.why !== undefined),
    built: entries.filter((e) => e.why === undefined),
  };
}
