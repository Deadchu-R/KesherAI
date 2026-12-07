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

/** A design as the canvas index carries it (`?fields=canvas`). */
export interface CanvasIndexItem {
  id: string;
  title: string;
  screen: string;
  state: DesignProposal["state"];
  receivedAt: string;
  render: DesignProposal["render"];
  updateOf?: string;
  supersededBy?: string;
  /** The pictures' version: when they were rendered (else when the design came). */
  v: string;
  /** While "waiting": how many designs render before it (0: it is being rendered now). */
  ahead?: number;
  /** First in the queue and held there while a game runs (the canvas says "Paused for a game"). */
  game?: boolean;
}

/**
 * A design as the Designs canvas needs it (2026-12-07, its small index): only what places and labels an artboard and
 * the pictures' version, no notes or records, so 176+ designs come in a few kilobytes and the canvas opens at once.
 *
 * @param p - The whole proposal.
 * @param ahead - While it waits in the render queue: how many render before it (the store's `queueAhead`).
 * @param game - The render queue waits for a game to close on this design (the store's `heldByGame`).
 * @returns The index entry.
 */
export function canvasIndexItem(p: DesignProposal, ahead?: number, game = false): CanvasIndexItem {
  const out: CanvasIndexItem = { id: p.id, title: p.title, screen: p.screen, state: p.state, receivedAt: p.receivedAt, render: p.render, v: p.renderedAt ?? p.receivedAt };
  if (p.render === "waiting" && ahead !== undefined) out.ahead = ahead;
  if (p.render === "waiting" && game) out.game = true;
  if (p.updateOf) out.updateOf = p.updateOf;
  if (p.supersededBy) out.supersededBy = p.supersededBy;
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
