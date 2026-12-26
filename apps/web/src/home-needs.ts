/**
 * The pure half of "needs me" on the Home (PersonalHome): one list of what waits for the user, each with its category
 * and a rough time to do it, and the "I have 5 minutes" filter. No React and no network.
 */
import type { WaitItem, WaitKind } from "@kesher/shared";
import type { InboxApproval } from "./pages/InboxBell";

/** One thing that waits for the user: an approval card, or another wait. */
export type Need = { key: string; kind: WaitKind; minutes: number } & ({ approval: InboxApproval; wait?: never } | { wait: WaitItem; approval?: never });

/** The longest item the 5-minute filter keeps. */
export const QUICK_MINUTES = 5;

/**
 * A rule of thumb by the kind of wait (nothing measures it): a yes or no takes a minute, a free answer three, and work
 * to read through ten.
 *
 * @param kind - The wait's kind.
 * @param choices - Whether it has ready answers.
 */
export function minutesFor(kind: WaitKind, choices: boolean): number {
  if (kind === "approval") return 1;
  if (kind === "question") return choices ? 1 : 3;
  return 10;
}

/**
 * @param approvals - The waiting approval cards.
 * @param waits - The user's other waits (approvals are left out: they have their cards).
 * @returns Both as one list, approvals first.
 */
export function needsOf(approvals: readonly InboxApproval[], waits: readonly WaitItem[]): Need[] {
  return [
    ...approvals.map((a): Need => ({ key: a.requestId, kind: "approval", minutes: minutesFor("approval", true), approval: a })),
    ...waits.map((w): Need => ({ key: w.ask?.questionId ?? `${w.link}-${w.since}`, kind: w.what, minutes: minutesFor(w.what, !!w.ask?.options?.length), wait: w })),
  ];
}

/** @returns The items of one category (all without `kind`), only the short ones with `quick`. */
export function filterNeeds(needs: readonly Need[], f: { kind?: WaitKind | undefined; quick?: boolean }): Need[] {
  return needs.filter((n) => (!f.kind || n.kind === f.kind) && (!f.quick || n.minutes <= QUICK_MINUTES));
}

/** How many waiting items show before "N more". */
export const TOP_NEEDS = 3;

// What holds an agent up comes before work to read through.
const RANK: Record<WaitKind, number> = { approval: 0, question: 1, task: 2, review: 3 };

/** @returns The list with the most important first; within a kind the order stays (oldest first). */
export function byImportance(needs: readonly Need[]): Need[] {
  return [...needs].sort((a, b) => RANK[a.kind] - RANK[b.kind]);
}
