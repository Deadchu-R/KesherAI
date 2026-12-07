/**
 * The two-way handshake of "Copy many for Gemini" (Roee, 6.12): a copy no longer puts its tasks "in progress" by itself.
 * Gemini first chooses which of the copy's tasks it will do, tells KesherAI through the connector's
 * {@link BATCH_CLAIM.claimTool} and waits for the answer (accepted / already taken by another copy / not offered); only the
 * accepted ones are its own. When it has delivered them it calls {@link BATCH_CLAIM.doneTool} and waits for that answer too.
 *
 * States of one item: offered (waiting) → copied, awaiting claim ("sent, unconfirmed") → claimed (in progress at Gemini) →
 * done. A copy nobody claims within {@link BATCH_CLAIM.unconfirmedMinutes} is offered again (it holds no slot any more), so
 * nothing is lost when Gemini has no connector; a claimed one holds its slot until its answer arrives or
 * `GEMINI_BATCH.inFlightHours` pass. Pure: no I/O, no clock (the PC's service, core gemini-batch.ts, passes the time).
 */
import { BATCH_KEY } from "./gemini-batch-request.js";

/** The handshake's tools and limits. */
export const BATCH_CLAIM = {
  /** The Gemini connector tool that claims tasks of a copy. */
  claimTool: "kesher_batch_claim",
  /** The Gemini connector tool that says the claimed tasks were delivered. */
  doneTool: "kesher_batch_done",
  /** How long a copied but unclaimed item stays "sent" before a later copy offers it again. */
  unconfirmedMinutes: 30,
  /** The most keys in one claim or done call (a copy holds at most 12). */
  maxIds: 24,
  /** The most characters of the optional short plan kept with a claim. */
  planChars: 600,
} as const;

/** A copy's id as the prompt names it (`<stamp>-<index>`): lower-case letters and digits, then the copy's number. */
export const BATCH_COPY_ID = /^[a-z0-9]{1,16}-\d{1,2}$/;

/** A provider or executor id as a claim names it (`gemini`, `antigravity`, `opencode`, ...): lower-case letters, digits and dashes. */
export const BATCH_PROVIDER = /^[a-z][a-z0-9-]{1,23}$/;

/** The provider a claim without `by` belongs to (the Gemini chat that pasted the copy). */
export const BATCH_DEFAULT_PROVIDER = "gemini";

/** The claim fields of a saved mark (core gemini-batch.ts `GeminiBatchSaved.marks`). */
export interface BatchClaimMark {
  /** When it was copied (ISO). */
  at: string;
  /** Set by a clipboard copy: the item waits for Gemini's claim. Absent on marks from before the handshake (treated as claimed). */
  copied?: true;
  /** When Gemini claimed it (ISO), and the copy it claimed it from. */
  claimedAt?: string;
  copy?: string;
  /** The provider that claimed it (absent on older claims: Gemini). */
  by?: string;
}

/** Where an item stands: copied and awaiting a claim, claimed, or copied so long ago without a claim that it is offered again. */
export type BatchClaimPhase = "unconfirmed" | "claimed" | "stale";

/**
 * The phase of a saved mark.
 *
 * @param m - The mark.
 * @param now - The time (ms).
 * @param minutes - How long an unclaimed copy waits (default {@link BATCH_CLAIM.unconfirmedMinutes}).
 * @returns "claimed" also for a mark from before the handshake (it was in progress then).
 */
export function batchClaimPhase(m: BatchClaimMark, now: number, minutes: number = BATCH_CLAIM.unconfirmedMinutes): BatchClaimPhase {
  if (m.claimedAt || !m.copied) return "claimed";
  return now - Date.parse(m.at) > minutes * 60_000 ? "stale" : "unconfirmed";
}

/** A checked claim or done call. */
export interface BatchClaimArgs {
  ids: string[];
  /** The copy's id from its prompt (absent: an older copy; then a repeat claim counts as the same chat). */
  copy?: string;
  /** The provider or executor making the call ({@link BATCH_PROVIDER}); absent means {@link BATCH_DEFAULT_PROVIDER}. */
  by?: string;
  /** The short plan (claim only). */
  plan?: string;
}

/**
 * Checks the arguments of {@link BATCH_CLAIM.claimTool} / {@link BATCH_CLAIM.doneTool} (on the hub and again on the PC).
 *
 * @param x - The raw arguments: `ids` (item keys `<kind>:<id>`), optional `copy` and `plan`.
 * @returns The clean arguments (keys deduplicated, the plan one trimmed line block), or the reason in words.
 */
export function parseBatchClaim(x: unknown): { ok: true; value: BatchClaimArgs } | { ok: false; error: string } {
  if (!x || typeof x !== "object" || Array.isArray(x)) return { ok: false, error: "Send an object with ids." };
  const a = x as Record<string, unknown>;
  const extra = Object.keys(a).find((k) => k !== "ids" && k !== "copy" && k !== "plan" && k !== "by");
  if (extra) return { ok: false, error: `Unknown field "${extra.slice(0, 40)}".` };
  const ids = a.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > BATCH_CLAIM.maxIds || ids.some((i) => typeof i !== "string" || !BATCH_KEY.test(i))) {
    return { ok: false, error: `ids must be 1 to ${BATCH_CLAIM.maxIds} task keys exactly as the copy lists them (<kind>:<id>, e.g. design:t12).` };
  }
  if (a.copy !== undefined && (typeof a.copy !== "string" || !BATCH_COPY_ID.test(a.copy))) return { ok: false, error: "copy must be the copy id the prompt gives (e.g. m4k2x1-1)." };
  if (a.by !== undefined && (typeof a.by !== "string" || !BATCH_PROVIDER.test(a.by))) return { ok: false, error: "by must be a provider id in lower case (e.g. gemini)." };
  if (a.plan !== undefined && typeof a.plan !== "string") return { ok: false, error: "plan must be text." };
  const plan = typeof a.plan === "string" ? a.plan.replace(/\p{Cc}/gu, (c) => (c === "\n" ? c : " ")).trim().slice(0, BATCH_CLAIM.planChars) : "";
  return { ok: true, value: { ids: [...new Set(ids as string[])], ...(a.copy ? { copy: a.copy as string } : {}), ...(a.by && a.by !== BATCH_DEFAULT_PROVIDER ? { by: a.by as string } : {}), ...(plan ? { plan } : {}) } };
}

/** What a claim did with each key. */
export interface BatchClaimResult {
  /** Now this chat's (newly, or again by the same copy). */
  accepted: string[];
  /** Already claimed by another copy: not this chat's. */
  taken: string[];
  /** Not offered: never copied, already done, or no such task. */
  unknown: string[];
}

/** What a done call did with each key. */
export interface BatchDoneResult {
  /** Moved from in progress to done now. */
  matched: string[];
  /** Were done already (a repeated call). */
  already: string[];
  /** Not in progress here. */
  unmatched: string[];
  /** Claimed by another copy or provider: this call may not finish them. */
  mismatched?: string[];
}

const list = (keys: readonly string[]) => keys.join(", ");

/**
 * The answer Gemini reads after a claim: which tasks are its own now and which it must skip.
 *
 * @param r - What the claim did.
 */
export function batchClaimAck(r: BatchClaimResult): string {
  const lines = [`KesherAI received your claim: ${r.accepted.length} accepted, ${r.taken.length + r.unknown.length} rejected.`];
  lines.push(r.accepted.length ? `Accepted (yours now, do these): ${list(r.accepted)}.` : "Nothing was accepted: do none of these tasks.");
  if (r.taken.length) lines.push(`Rejected, already claimed by another copy (skip them): ${list(r.taken)}.`);
  if (r.unknown.length) lines.push(`Rejected, not offered now (already done, or never copied; skip them): ${list(r.unknown)}.`);
  if (r.accepted.length) lines.push(`Do the accepted tasks now and deliver each as its delivery section says, then call ${BATCH_CLAIM.doneTool} with their ids.`);
  return lines.join("\n");
}

/**
 * The answer Gemini reads after a done call.
 *
 * @param r - What the done call did.
 */
export function batchDoneAck(r: BatchDoneResult): string {
  const mismatched = r.mismatched ?? [];
  const lines = [`KesherAI received: ${r.matched.length + r.already.length} matched, ${r.unmatched.length + mismatched.length} unmatched.`];
  if (r.matched.length) lines.push(`Done now: ${list(r.matched)}.`);
  if (r.already.length) lines.push(`Already marked done before: ${list(r.already)}.`);
  if (mismatched.length) lines.push(`Refused, claimed by another copy or provider (send the copy id and provider that claimed them; do not finish other chats' tasks): ${list(mismatched)}.`);
  if (r.unmatched.length) lines.push(`Not in progress here (check the ids, or they were never claimed): ${list(r.unmatched)}.`);
  return lines.join("\n");
}

/**
 * The steps a copy starts with: choose, claim and wait, do, then say done and wait.
 *
 * @param copy - The copy's id ({@link BATCH_COPY_ID}).
 * @param keys - The item keys of this copy, in order.
 */
export function batchClaimSteps(copy: string, keys: readonly string[]): string {
  const n = keys.length;
  return [
    `Steps (copy id ${copy}; task keys: ${list(keys)}):`,
    `1. First choose the tasks you can do fully in this chat now: up to ${n}, fewer if you cannot do them all well.`,
    `2. Before any answer or design, call the KesherAI connector's ${BATCH_CLAIM.claimTool} with copy "${copy}", ids = the chosen keys, and optionally plan = one short line per task. Wait for its answer and do ONLY the ids it accepts; skip the rejected ones (another chat has them).`,
    "3. Do each accepted task and deliver it as its delivery section at the end says.",
    `4. When they are delivered, call ${BATCH_CLAIM.doneTool} with copy "${copy}" and the delivered ids, and wait for its answer.`,
    `No KesherAI tools in this chat: write the line "Taking: <keys>" first, then do those tasks.`,
  ].join("\n");
}
