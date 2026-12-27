/**
 * The lead session and updates (14.12: the 0.6.637 install-when-free around 00:00 restarted KesherAI and cut off the
 * Claude Code session that led the night, so the night's planned work never ran). The lead is a Claude Code session on
 * this PC that works through KesherAI's MCP server (`/mcp`); every tool call it makes is a life sign. Two rules:
 *
 * 1. Install-when-free treats an active lead as running work: the update waits while the lead called KesherAI in the
 *    last {@link LEAD_SESSION.activeMs} (a dead lead never holds it), and at most {@link LEAD_SESSION.capMs} from the
 *    start of the wait (then it installs anyway). Games never hold updates; "Stop everything and update now" still
 *    installs at once.
 * 2. Before any restart an active lead is written down (a resume note); after the start KesherAI tells the lead in its
 *    channel and, when the lead shows no life within {@link LEAD_SESSION.graceMs}, starts it again with its plan.
 *
 * Pure: the PC's side is core/lead-session.ts.
 */
import { EVERY_FILE, leadFirstStep, type HasFile } from "./project-files.js";

/** The limits. */
export const LEAD_SESSION = {
  /** A lead that called KesherAI this recently is working (holds the update). */
  activeMs: 20 * 60_000,
  /** The longest an update waits for the lead, from the start of the wait; then it installs anyway. */
  capMs: 2 * 3600_000,
  /** After the start, how long the lead has to show life by itself before KesherAI starts it again. */
  graceMs: 10 * 60_000,
  /** A resume note older than this is dropped (a restart long after the lead stopped does not wake it). */
  noteMaxAgeMs: 6 * 3600_000,
} as const;

/** What the lead means for an update now. */
export type LeadHold =
  /** No lead seen recently: nothing to wait for. */
  | "none"
  /** The lead works now: the update waits. */
  | "active"
  /** The lead works, but the update already waited {@link LEAD_SESSION.capMs}: it installs anyway. */
  | "capped";

/**
 * Whether the lead holds an update now.
 *
 * @param lastSeen - When the lead last called KesherAI (ms), if ever.
 * @param now - The time now (ms).
 * @param waitingSince - When the update started waiting for a free moment (ms), if it waits.
 * @returns none (stale or never seen), active, or capped.
 */
export function leadHoldOf(lastSeen: number | undefined, now: number, waitingSince?: number): LeadHold {
  if (lastSeen === undefined || now - lastSeen >= LEAD_SESSION.activeMs) return "none";
  if (waitingSince !== undefined && now - waitingSince >= LEAD_SESSION.capMs) return "capped";
  return "active";
}

/** What is written down before a restart while the lead works. */
export interface LeadResumeNote {
  /** When it was written (ms). */
  at: number;
  /** Why KesherAI closed (update, restart, shutdown). */
  reason: string;
  /** When the lead last called KesherAI before the close (ms). */
  lastSeen: number;
  /** The version being installed, when known. */
  version?: string;
}

/**
 * The resume note to write before a restart, or undefined when no lead works now.
 *
 * @param lastSeen - When the lead last called KesherAI (ms), if ever.
 * @param now - The time now (ms).
 * @param reason - Why KesherAI closes.
 * @param version - The version being installed, when known.
 */
export function leadResumeNoteOf(lastSeen: number | undefined, now: number, reason: string, version?: string): LeadResumeNote | undefined {
  if (lastSeen === undefined || now - lastSeen >= LEAD_SESSION.activeMs) return undefined;
  return { at: now, reason, lastSeen, ...(version ? { version } : {}) };
}

/** What to do about a resume note after the start. */
export type LeadResumeStep =
  /** No note: nothing. */
  | "none"
  /** The note is too old: drop it. */
  | "expired"
  /** The lead showed life since the start (it survived the restart): tell it, start nothing. */
  | "alive"
  /** Give the lead its grace time to come back by itself. */
  | "wait"
  /** The lead did not come back: start it again with its plan. */
  | "resume";

/**
 * One look at a resume note after the start (pure, for the tests).
 *
 * @param note - The note from before the restart, if any.
 * @param startedAt - When this KesherAI started (ms).
 * @param now - The time now (ms).
 * @param lastSeen - When the lead last called KesherAI (ms), if ever.
 */
export function leadResumeStep(note: LeadResumeNote | undefined, startedAt: number, now: number, lastSeen?: number): LeadResumeStep {
  if (!note) return "none";
  if (now - note.at >= LEAD_SESSION.noteMaxAgeMs) return "expired";
  if (lastSeen !== undefined && lastSeen >= startedAt) return "alive";
  if (now - startedAt < LEAD_SESSION.graceMs) return "wait";
  return "resume";
}

/**
 * The prompt of a lead that KesherAI starts again after a restart: where its plan is and what to check first.
 *
 * @param note - The resume note.
 * @param has - The project's files.
 */
export function leadResumePrompt(note: LeadResumeNote, has: HasFile = EVERY_FILE): string {
  const why = note.reason === "update" ? `an update${note.version ? ` (${note.version})` : ""} installed` : `KesherAI restarted (${note.reason})`;
  return [
    `You are KesherAI's lead (Claude Code). The previous lead session was cut off at ${new Date(note.at).toISOString()} because ${why}; KesherAI started you to carry on.`,
    leadFirstStep(has, "plan in progress"),
    "2. Check what already finished (git log, the task inbox: kesher_tasks) and carry on from the item that was cut off; do not redo finished items.",
    "3. Do nothing that needs an approval prompt; skip such steps and list them. If no plan is in progress, post one line with kesher_lead_reply and stop.",
  ].join("\n");
}

/**
 * The line KesherAI posts in the lead channel after the start (English for Claude, Hebrew for the owner).
 *
 * @param note - The resume note.
 * @param step - What KesherAI did: the lead was alive, or it was started again.
 */
export function leadResumeMessage(note: LeadResumeNote, step: "alive" | "resume"): string {
  const what = note.reason === "update" ? `an update${note.version ? ` (${note.version})` : ""}` : `a restart (${note.reason})`;
  return step === "alive"
    ? `KesherAI is back after ${what}; carry on with your plan from the item that was cut off. / KesherAI חזר אחרי ${note.reason === "update" ? "עדכון" : "הפעלה מחדש"}; ממשיכים בתוכנית מהפריט שנקטע.`
    : `KesherAI is back after ${what} and the lead did not answer, so it started a new lead session with the plan. / שיחת הניהול לא חזרה אחרי ${note.reason === "update" ? "העדכון" : "ההפעלה מחדש"}, אז KesherAI הפעיל אותה מחדש עם התוכנית.`;
}
