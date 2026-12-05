/**
 * "While You Were Away" digest: collects agent completions, failures and approvals that happened while the user was
 * away, and exposes them as a short list for the home-screen card and the phone app. Pure functions over the notifier's
 * sent history so the route stays thin and testable.
 */

import type { Note } from "../notify.js";

/** A sent note as stored by the Notifier: the base Note plus the timestamp and delivery channels. */
interface SentNote extends Note {
 at: number;
 channels: string[];
}

/** One item in the away digest. */
export interface AwayDigestItem {
 title: string;
 body?: string;
 path?: string;
 at: number;
 failed: boolean;
 approval: boolean;
 resolved?: string;
}

/** The digest response. */
export interface AwayDigest {
 items: AwayDigestItem[];
 since: number;
}

/** Default lookback when no `since` is given: one hour. */
export const AWAY_DIGEST_DEFAULT_LOOKBACK_MS = 3_600_000;

/** Most items returned: keeps the card and notification short. */
const MAX_ITEMS = 20;

/**
 * Whether a notification belongs in the away digest: background agent completions/failures (helper-*) and approval
 * asks (raised_hand). Other notes (chat answers, downloads, health) stay out.
 */
function isAwayItem(n: SentNote): boolean {
 if (n.ref?.startsWith("helper-")) return true;
 if (n.tags?.includes("raised_hand")) return true;
 return false;
}

/**
 * Builds the "While You Were Away" digest from the notifier's sent history.
 *
 * @param sent - The notifier's sent notes (newest last), each with its timestamp.
 * @param sinceMs - Epoch ms; only notes at or after this time are included. Defaults to one hour ago.
 * @returns The digest, sorted newest first and capped to {@link MAX_ITEMS}.
 */
export function buildAwayDigest(sent: readonly SentNote[], sinceMs?: number): AwayDigest {
 const since = Number.isFinite(sinceMs ?? NaN) && (sinceMs ?? 0) > 0 ? sinceMs! : Date.now() - AWAY_DIGEST_DEFAULT_LOOKBACK_MS;
 const items: AwayDigestItem[] = [];
 for (let i = sent.length - 1; i >= 0; i--) {
 const n = sent[i]!;
 if (n.at < since) continue;
 if (!isAwayItem(n)) continue;
 items.push({
 title: n.title,
 body: n.body,
 path: n.path,
 at: n.at,
 failed: n.tags?.includes("warning") === true,
 approval: n.tags?.includes("raised_hand") === true,
 resolved: n.resolved,
 });
 if (items.length >= MAX_ITEMS) break;
 }
 return { items, since };
}