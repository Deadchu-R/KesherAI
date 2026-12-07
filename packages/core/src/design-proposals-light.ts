/**
 * The summary list of `GET /api/design-proposals?fields=summary` (2026-12): the phone and the research views poll the
 * designs every few seconds, and a card needs its title, state and short texts, not every long note or render error.
 * The answer carries a `rev` (a hash of the body), so a client redraws only when it changed, and an ETag so an
 * unchanged poll answers 304 with no body.
 */
import { createHash } from "node:crypto";
import type { DesignProposal } from "./design-proposals.js";

/** The most characters of a design's notes the summary carries (the card shows them as a short paragraph). */
export const SUMMARY_NOTES_CHARS = 600;
/** The most characters of a note, or of a render error, the summary carries. */
export const SUMMARY_NOTE_CHARS = 300;

/** A string cut to `n` characters (anything else as it is). */
const cut = <T>(v: T, n: number): T => (typeof v === "string" && v.length > n ? (v.slice(0, n) as unknown as T) : v);

/**
 * A design as the summary list carries it: every field, with the long texts cut. The page and the pictures are their
 * own routes already, so only the texts can be long.
 *
 * @param p - The whole proposal.
 * @returns The summary (`lite: "summary"` says it is cut).
 */
export function summaryProposal(p: DesignProposal): DesignProposal & { lite: "summary" } {
  const out: DesignProposal & { lite: "summary" } = { ...p, lite: "summary", notes: cut(p.notes, SUMMARY_NOTES_CHARS) };
  if (p.note !== undefined) out.note = cut(p.note, SUMMARY_NOTE_CHARS);
  if (p.renderError !== undefined) out.renderError = cut(p.renderError, SUMMARY_NOTE_CHARS);
  return out;
}

/**
 * A short tag of a serialized list: the same list gives the same tag, so a client compares tags, not lists.
 *
 * @param body - The serialized items.
 * @returns A 22-character tag.
 */
export function listRev(body: string): string {
  return createHash("sha1").update(body).digest("base64url").slice(0, 22);
}
