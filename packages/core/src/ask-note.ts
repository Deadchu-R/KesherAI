import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { redact } from "./fault-log.js";

/**
 * Ask notifications: one path for everything that waits for the user's answer (an Antigravity task waiting for Run,
 * a chat's approval card, an ask_user question, a sign-in card, a download ask). Each one shows THE QUESTION itself
 * and up to 3 buttons on the phone; every button is a one-time code behind one of four routes:
 *
 * - `quick-run`: Run an inbox ask (through the inbox's answerRun, the same path as the hub's Run button).
 * - `quick-cancel`: "Not now" for an inbox ask.
 * - `quick-approve`: Approve / Deny a chat's approval card.
 * - `quick-answer`: one option of an ask_user question (or Continue / Cancel of a sign-in card).
 * - `quick-stop`: "Stop task" on a running task's progress note (phone and watch; the same stop as the hub's button).
 *
 * The codes follow the quick-approve rules: 24 random bytes, 15 minutes, single use. All the buttons of one ask form a
 * group: using one, or the ask being answered elsewhere, voids the whole group, and a later tap on any of them is told
 * "כבר נענה / Already answered" (the used code is remembered until it would have expired, never longer).
 */

/** What an ask is: Run / Not now, Approve / Deny, or a choice among options. */
export type AskKind = "run" | "approve" | "choose";

/** The five button routes (each under `/api/<route>/<code>`). */
export type AskRoute = "quick-run" | "quick-cancel" | "quick-approve" | "quick-answer" | "quick-stop";

/** What one button does when its code is used. */
export type AskAction =
  | { route: "quick-run"; requestId: string }
  | { route: "quick-cancel"; requestId: string }
  | { route: "quick-approve"; convId: string; requestId: string; decision: "allow" | "deny" }
  | { route: "quick-answer"; convId: string; questionId: string; text: string }
  | { route: "quick-stop"; taskId: string };

/** The language of the button labels (the phone app's own language, as it told this computer). */
export type AskLang = "he" | "en";

/** How long a button works (as quick-approve always did). */
export const ASK_CODE_MS = 15 * 60_000;

/** Most buttons a notification shows (Android shows 3). */
export const MAX_ASK_BUTTONS = 3;

/** The longest question line. */
const QUESTION_CHARS = 120;

/** Fixed labels, in Hebrew and English. */
const LABELS = {
  run: { he: "▶ הרץ", en: "▶ Run" },
  notNow: { he: "לא עכשיו", en: "Not now" },
  approve: { he: "אשר", en: "Approve" },
  deny: { he: "דחה", en: "Deny" },
  continue: { he: "המשך", en: "Continue" },
  cancel: { he: "בטל", en: "Cancel" },
  stop: { he: "עצור משימה", en: "Stop task" },
} as const;

/** Fixed lines of ask notifications, in Hebrew and English (the phone's language decides which one is shown). */
export const ASK_LINES = {
  waitingTitle: { he: "מחכה לך", en: "Waiting for you" },
  questionBody: { he: "הסוכן שאל אותך שאלה.", en: "The agent asked you a question." },
  needsApproval: { he: "צריך את האישור שלך", en: "Needs your approval" },
  signInNeeded: { he: "צריך להתחבר", en: "Sign in needed" },
  runTask: { he: "להריץ את המשימה?", en: "Run this task?" },
} as const;

/** One fixed line of an ask notification in the phone's language. */
export function askLine(key: keyof typeof ASK_LINES, lang: AskLang | undefined): string {
  return ASK_LINES[key][lang === "en" ? "en" : "he"];
}

/** The text a second tap on a used button gets back (the phone shows it as is). */
export const ALREADY_ANSWERED = "כבר נענה / Already answered";

/**
 * One fixed button label in the phone's language.
 *
 * @param key - Which button.
 * @param lang - The phone's language (anything but "en" is Hebrew, the default).
 * @returns The label.
 */
export function askLabel(key: keyof typeof LABELS, lang: AskLang | undefined): string {
  return LABELS[key][lang === "en" ? "en" : "he"];
}

/**
 * The question line of an ask, safe to show on the user's own devices even with "include text" off: one line, at most
 * 120 characters, with keys and tokens masked (fault-log.ts redact), the home folder shortened to `~`, and every
 * absolute path outside the project (a drive letter, a network share, `/home/…`, `/Users/…`, `~/…`) and every email
 * address replaced by `…`. Paths inside the project are written relative by the agent and stay readable.
 *
 * @param text - The raw question (a task title, an approval's purpose, an ask_user question).
 * @param home - The home folder to hide (tests pass their own).
 * @returns The line, or "" when nothing is left.
 */
export function askQuestionLine(text: string, home = homedir()): string {
  const line = redact(String(text ?? "").replace(/\s+/g, " "), home)
    .replace(/[\w.+-]{1,254}@[\w-]+(\.[\w-]+)+/g, "…")
    .replace(/(^|[\s"'`(=:])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/(?:home|Users|root|mnt|media|var|etc|tmp|opt|srv|private)\/)[^\s"'`)]*/g, "$1…")
    // A long run of letters and digits with no spaces is a key or a token (a relative path has "/" and stays).
    .replace(/\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{32,}={0,2}/g, "…")
    .trim();
  return line.length > QUESTION_CHARS ? `${line.slice(0, QUESTION_CHARS - 1).trimEnd()}…` : line;
}

/** What an ask's answer log keeps of it (ask-answers.ts): a safe short title and how risky it was. */
export interface AskMeta {
  /** The ask's safe question line or title (already made safe by {@link askQuestionLine}). */
  title?: string;
  /** "high": a high-risk ask (its yes stays on the phone). */
  risk?: "high";
  /** The approval broker's signed challenge (approval-broker.ts): the answer counts only when it verifies. */
  challenge?: string;
}

/** One live or used code. */
interface Code {
  group: string;
  action: AskAction;
  meta?: AskMeta;
  expires: number;
  /** Used, or its ask was answered elsewhere: a tap is told "Already answered". */
  used?: boolean;
}

/** What using a code gave: its action, "answered" (used before or answered elsewhere), or "gone" (unknown or too old). */
export type AskTake = { action: AskAction; meta?: AskMeta } | "answered" | "gone";

/** The one-time codes behind ask buttons (see the file's notes). */
export class AskCodes {
  private readonly codes = new Map<string, Code>();

  /** @param now - The clock (tests move it). */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * New codes for one ask's buttons. An earlier ask of the same group is voided first (one open ask per group).
   *
   * @param group - The ask's id (a chat, or an inbox ask's request id).
   * @param actions - One action per button.
   * @param ms - How long they work (at most {@link ASK_CODE_MS}).
   * @param meta - What the answer log keeps of the ask (title, risk); optional.
   * @returns One code per action, in the same order (32 URL-safe characters each).
   */
  issue(group: string, actions: AskAction[], ms = ASK_CODE_MS, meta?: AskMeta): string[] {
    this.sweep();
    this.close(group);
    const expires = this.now() + Math.max(0, Math.min(ms, ASK_CODE_MS));
    return actions.map((action) => {
      const code = randomBytes(24).toString("base64url");
      this.codes.set(code, { group, action, expires, ...(meta ? { meta } : {}) });
      return code;
    });
  }

  /**
   * Uses a code once. A code only works on its own route (a Run code cannot approve a command). Using it voids the
   * other buttons of the same ask.
   *
   * @param code - The button's code.
   * @param route - The route it came in on.
   * @param decision - For quick-approve: the `?d=` it came with (it must be the code's own).
   * @returns Its action, or why not.
   */
  take(code: string, route: AskRoute, decision?: string): AskTake {
    const c = this.codes.get(code);
    if (!c || c.expires < this.now() || c.action.route !== route) return "gone";
    if (c.action.route === "quick-approve" && decision !== undefined && decision !== c.action.decision) return "gone";
    if (c.used) return "answered";
    this.close(c.group);
    return { action: c.action, ...(c.meta ? { meta: c.meta } : {}) };
  }

  /**
   * The live, unused code of an ask that still has time left (so a repeated note, such as a task's progress, keeps one
   * button instead of voiding the one a watch is holding).
   *
   * @param group - The ask's id.
   * @param minMs - It must still work for at least this long.
   * @returns The code and how long it still works, or undefined.
   */
  live(group: string, minMs: number): { code: string; ms: number } | undefined {
    const now = this.now();
    for (const [code, c] of this.codes) if (c.group === group && !c.used && c.expires - now >= minMs) return { code, ms: c.expires - now };
    return undefined;
  }

  /**
   * Voids every live code of an ask (it was answered, here or elsewhere).
   *
   * @param group - The ask's id.
   * @returns Whether any code was still live.
   */
  close(group: string): boolean {
    let live = false;
    for (const c of this.codes.values()) {
      if (c.group !== group || c.used) continue;
      c.used = true;
      live = true;
    }
    return live;
  }

  /** Forgets codes past their time (a used one is remembered only that long). */
  private sweep(): void {
    const now = this.now();
    for (const [k, c] of this.codes) if (c.expires < now) this.codes.delete(k);
  }
}

/** What {@link inboxRunAnswer} needs of the task inbox (inbox-runner.ts). */
export interface InboxAnswers {
  answerMessage(requestId: string, decision: "allow" | "deny", by: string): Promise<boolean>;
  answerRun(requestId: string, decision: "allow" | "deny", by: string): Promise<unknown>;
}

/**
 * The answer path of an inbox ask's Run / Not now buttons: a chat's message ask first, else the task's ask, both
 * through the same calls as the hub's buttons (answerMessage, answerRun). A Run that cannot start (another task is
 * running, the limit is reached) still used the ask: `failed` tells the user why.
 *
 * @param inbox - The task inbox.
 * @param failed - Tells the user why a Run did not start.
 * @returns The answer function for the notifier's `runAnswer`.
 */
export function inboxRunAnswer(inbox: InboxAnswers, failed: (why: string) => void): (requestId: string, decision: "allow" | "deny", by: string) => Promise<boolean> {
  return async (requestId, decision, by) => {
    if (await inbox.answerMessage(requestId, decision, by)) return true;
    try {
      return !!(await inbox.answerRun(requestId, decision, by));
    } catch (e) {
      failed(`${(e as Error).message}`.slice(0, 200));
      return true;
    }
  };
}

/**
 * The path a button POSTs to. quick-approve keeps its `?d=` (the phone app checks the address's form).
 *
 * @param action - What the button does.
 * @param code - Its code.
 * @returns The path, relative to KesherAI's address.
 */
export function askButtonPath(action: AskAction, code: string): string {
  return `api/${action.route}/${code}${action.route === "quick-approve" ? `?d=${action.decision}` : ""}`;
}
