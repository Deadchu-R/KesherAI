import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AgentEvent, HelperRunInfo, NotifyCategory, WatchStatusMessage } from "@kesher/shared";
import { categoryOfNote, categoryReachesPhone, quietMutesNote } from "@kesher/shared";
import type { KesherConfig } from "./config.js";
import type { PhoneMessage } from "./phone-push.js";
import { phoneMessage } from "./phone-push.js";
import { controlNoteDelay } from "./control-live.js";
import { resultExcerpt } from "./result-excerpt.js";
import type { AskAction, AskKind, AskLang, AskRoute } from "./ask-note.js";
import { WATCH_TEST_PREFIX } from "./watch-notify-test.js";
import type { AskAnswerRecord } from "@kesher/shared";
import { answerRecordOf, type AnswerSource, type AskAnswers } from "./ask-answers.js";
import { ASK_CODE_MS, AskCodes, MAX_ASK_BUTTONS, askButtonPath, askLabel, askLine, askQuestionLine } from "./ask-note.js";
import { userOnlyApproval } from "./hub-approvals.js";
import { approvalSummary, type RiskVerdict } from "@kesher/agent";
import { classifyApproval, remoteMayApprove, type ApprovalBroker } from "./approval-broker.js";
import { bi, chosenLang, hebrewOr } from "./ui-lang.js";
import { writeFileSafe } from "./replace-file.js";

/**
 * Notifications: on the phone (ntfy) and on this computer, when a long chat
 * or agent run ends, a download finishes, or an agent has been waiting a
 * minute for an approval or an answer.
 *
 * ntfy (https://ntfy.sh, open source) delivers to its phone app without an
 * account: KesherAI posts to a long random topic only this user knows. By
 * default only the conversation's title is sent, not its content.
 */

/** One notification. */
export interface Note {
  title: string;
  body: string;
  /** Opens this when tapped (on the phone only with remote access from anywhere). */
  path?: string;
  /** ntfy tags (emoji names). */
  tags?: string[];
  /**
   * "research": a note of the Gemini research loop (research-notify.ts): the phone app shows it in its own channel
   * ("מחקרים") with its own icon, colour and group; the desktop app with its own icon.
   * "code": a note of the autonomy loop (autonomy.ts: PRs waiting for Roee, a release): its own channel ("קוד").
   */
  kind?: "research" | "code";
  priority?: 1 | 2 | 3 | 4 | 5;
  /**
   * Buttons on the phone's notification (and a watch's): each one POSTs to its path through "Access from anywhere".
   * `watch: false`: not on a paired watch (Approve of a high-risk ask: the watch gets Deny and "Open on phone").
   */
  actions?: Array<{ label: string; path: string; watch?: false }>;
  /** A high-risk ask (see {@link askRisk}): its Approve stays on the phone, never one tap on a watch. */
  risk?: "high";
  /** How long the buttons work (ms): the phone removes the notification (and the watch's copy) then. */
  ttl?: number;
  /** A note about a chat waiting for the user: its conversation, so the note is marked answered when it is. */
  ref?: string;
  /** How a waiting note ended ("answered", "stopped"…): shown in the list, not counted as new. */
  resolved?: string;
  /** "Send a test": the phone shows it even while its app is open on screen (a finished-work note stays quiet then). */
  test?: boolean;
  /** The watch test's id (watch-notify-test.ts): the phone app reports what it did with this note under it. */
  probe?: string;
  /** Only on this computer: not to the phone (the app or ntfy), e.g. a study reminder with phone reminders off. */
  computerOnly?: boolean;
  /**
   * Worth the phone (Roee 30.11): what needs his answer, tasks to run, big tasks starting and ending, reminders he set.
   * Notes without it (and without buttons, a question or the research channel) stay on the computer's list only:
   * background work such as hand-offs, quota, self-work steps and small tasks never buzzes the phone.
   */
  phone?: boolean;
  /**
   * What kind of note this is for "What reaches the phone" (NOTIFY_CATEGORIES in @kesher/shared). Missing: told
   * from the note itself ({@link phoneAllowed}). A category switched off keeps the note on this computer only.
   */
  category?: NotifyCategory;
  /** A progress bar for the phone app (see PhoneMessage `pg`); sent with {@link Notifier.phone}. */
  progress?: { v: number; max: number };
  /**
   * An ask's question line (already made safe by askQuestionLine): shown on the user's own devices (the phone app and
   * this computer) always, and through ntfy (a public server) only with "include text" on. Never kept in the history file.
   */
  question?: string;
  /**
   * A running task's id: {@link Notifier.phone} adds a one-time "Stop task" button to this note (phone and watch),
   * and a later note for the same `ref` without it takes the button away.
   */
  stopTask?: string;
  /** False: ntfy gets no buttons (an ask with "Approve / Deny buttons" off); the phone app still gets them. */
  ntfyButtons?: boolean;
}

/** One ask notification (see ask-note.ts and {@link Notifier.ask}). */
export interface AskSpec {
  kind: AskKind;
  /** The notification's id on the phone (a chat, or an inbox ask). */
  ref: string;
  /** The ask's id for its buttons (default `ref`): {@link Notifier.askAnswered} with it clears the notification. */
  group?: string;
  title: string;
  body: string;
  /** The raw question (made safe here). */
  question: string;
  /** Where a tap on the notification opens. */
  path: string;
  /** Up to 3 buttons; none when the matching answer path is missing or buttons are off. */
  buttons: Array<{ label: string; action: AskAction }>;
  /** How long the buttons work (at most 15 minutes). */
  ms?: number;
  /** "high": Approve only on the phone (see {@link askRisk}); a watch gets Deny and "Open on phone". */
  risk?: "high";
  /** The watch test (watch-notify-test.ts): always sent, and the phone app reports under this id what it did with it. */
  probe?: string;
  /**
   * A chat's approval and its risk verdict (approval-broker.ts): with a broker, its buttons carry a signed 120 s
   * challenge, a HIGH or blocked step gets Deny only, and the question line is the verdict's 80-character summary.
   */
  approval?: { taskId: string; step: string; verdict: RiskVerdict };
}

/**
 * What a button's code did: answered now, already answered (or answered elsewhere), unknown / too old, or refused by
 * the approval broker ("desktop": a HIGH step's Approve, or a challenge that did not check out; the desktop card decides).
 */
export type QuickResult = "ok" | "answered" | "gone" | "desktop";

/** Downloads smaller than this (200 MB) end quietly: a notification is only worth it for a long wait. */
export const BIG_DOWNLOAD_BYTES = 200 * 1024 ** 2;

/** What {@link downloadNote} needs of a download. */
export interface DownloadEnd {
  label: string;
  status: string;
  received: number;
  total?: number;
  error?: string;
  errorKind?: string;
}

/** A short cause for a failed download, in Hebrew and English (the notification has no room for more). */
const DOWNLOAD_CAUSE: Record<string, [he: string, en: string]> = {
  "disk-full": ["אין מקום בדיסק", "disk full"],
  auth: ["צריך טוקן של Hugging Face", "token needed"],
  network: ["החיבור נקטע", "connection lost"],
  changed: ["הקובץ השתנה באתר", "file changed"],
};

/**
 * The notification for a download that ended: "ההורדה הסתיימה / Download finished: name", or "ההורדה נכשלה / Download
 * failed: name — cause". Only for a done or failed download of at least {@link BIG_DOWNLOAD_BYTES} (its total size, or
 * what was received when the size is unknown); anything else gives nothing. It opens Downloads (the Models page).
 *
 * @param job - The download as it is now.
 * @returns The note to send, or undefined when there is none to send.
 */
export function downloadNote(job: DownloadEnd): Note | undefined {
  if (job.status !== "done" && job.status !== "failed") return undefined;
  if ((job.total ?? job.received) < BIG_DOWNLOAD_BYTES) return undefined;
  const name = job.label.split(/[\\/·]/).pop()?.trim() || job.label;
  if (job.status === "done") return { title: `${bi("ההורדה הסתיימה", "Download finished")}: ${name}`, body: `${(((job.total ?? job.received)) / 1024 ** 3).toFixed(1)} GB`, path: "#/models", tags: ["inbox_tray"] };
  const why = DOWNLOAD_CAUSE[job.errorKind ?? ""];
  const cause = why ? bi(...why) : "";
  return { title: `${bi("ההורדה נכשלה", "Download failed")}: ${name}${cause ? ` — ${cause}` : ""}`, body: (job.error ?? "").slice(0, 200) || bi("פתחו את KesherAI כדי לנסות שוב", "Open KesherAI to try again."), path: "#/models", tags: ["warning"], priority: 4 };
}

/**
 * Whether a note goes to the phone (Roee 30.11): asks with buttons or a question, the research channel, and notes
 * marked `phone`. Everything else is background and stays on the computer.
 *
 * @param n - The note.
 * @returns True when the phone should get it.
 */
export function phoneWorthy(n: Pick<Note, "phone" | "actions" | "question" | "kind">): boolean {
  return !!n.phone || !!n.actions?.length || !!n.question || n.kind === "research";
}

/**
 * Whether a note may go to the phone (the app or ntfy) with the user's category switches. A note whose category
 * cannot be told (an untagged phone alert: disk, update, security) always may, so no switch silences those.
 *
 * @param n - The note.
 * @param switches - config.notifications.categories.
 * @returns True when the phone may get it.
 */
export function phoneAllowed(n: Note, switches?: Record<string, boolean>): boolean {
  const cat = categoryOfNote(n);
  return cat === undefined ? phoneWorthy(n) : categoryReachesPhone(cat, switches);
}

type Settings = KesherConfig["notifications"];

/** Sends notifications and decides when work is worth one. */
export class Notifier {
  private started = new Map<string, number>();
  private waiting = new Map<string, NodeJS.Timeout>();
  /** One-time codes behind every ask's buttons (Approve / Deny, Run / Not now, an ask_user option). */
  private readonly codes = new AskCodes();
  /** An ask's group → its notification's id on the phone (to clear it when the ask is answered elsewhere). */
  private readonly askRefs = new Map<string, string>();
  /**
   * Answers an inbox ask from a notification's Run / Not now (set by build-inbox.ts: the inbox's answerRun or
   * answerMessage, the same path as the hub's Run button). `by` names the notification as the answerer.
   */
  runAnswer?: (requestId: string, decision: "allow" | "deny", by: string) => Promise<boolean>;
  /** Stops a running task from a notification's "Stop task" (build-inbox.ts: false when it is not running any more). */
  stopTask?: (taskId: string) => Promise<boolean>;
  /** The notes (by `ref`) that carry a Stop button now, to take it away when the task's note changes. */
  private readonly stopRefs = new Set<string>();
  /** Last notifications, newest last (for tests and the settings page). */
  readonly sent: Array<Note & { at: number; channels: string[] }> = [];
  private readonly listeners = new Set<(n: Note & { at: number }) => void>();

  /**
   * Listens to every note the PC sends (the lead chat's live feed, lead-feed.ts): the same source as the push
   * notifications, so nothing polls. Includes the phone-only progress notes.
   *
   * @param fn - Called with the note and its time.
   * @returns Stops listening.
   */
  onNote(fn: (n: Note & { at: number }) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  private emit(n: Note): void {
    for (const fn of this.listeners) {
      try {
        fn({ ...n, at: Date.now() });
      } catch {
        /* a listener must never break a notification */
      }
    }
  }
  /** Chats the user stopped, until their run's end is seen. */
  private readonly stoppedBy = new Set<string>();

  /**
   * @param settings - The user's notification settings (read each time).
   * @param opts - Where to send, and how to name and link things.
   */
  constructor(
    private readonly settings: () => Settings,
    private readonly opts: {
      /** Shows a notification on this computer; resolves false when the window is in front (then nothing is shown). */
      desktop?: (n: Note) => boolean | Promise<boolean>;
      /** The address of KesherAI from anywhere, when the tunnel runs. */
      publicUrl?: () => string | undefined;
      /** Answers an approval request (the Approve / Deny buttons). */
      decide?: (convId: string, requestId: string, decision: "allow" | "deny") => Promise<boolean>;
      /** Answers a chat's ask_user question (an option button, or a sign-in card's continue / cancel). */
      answer?: (convId: string, questionId: string, text: string) => Promise<boolean>;
      /** The phone app's language (as it told this computer), for the buttons' labels; absent: Hebrew. */
      lang?: () => AskLang | undefined;
      fetch?: typeof fetch;
      /** Keeps the last notifications in this file, so the notifications page still lists them after a restart. */
      history?: string;
      /** The KesherAI phone app's own notifications (live or UnifiedPush; phone-push.ts). */
      app?: { deliver: (m: PhoneMessage) => Promise<boolean>; hasReceivers: () => boolean };
      /** Whether a screen shows this chat's browser/computer approval now (the phone's live view, a visible card). */
      watching?: (convId: string) => boolean;
      /** The answers log (ask-answers.ts): every press of an ask's button is kept there; absent: not kept. */
      answers?: AskAnswers;
      /** The approval broker (approval-broker.ts): signed single-use 120 s challenges for remote approvals; absent: none. */
      broker?: ApprovalBroker;
    } = {},
  ) {
    if (opts.history) void this.loadHistory(opts.history);
  }

  private saving?: NodeJS.Timeout;
  private async loadHistory(file: string): Promise<void> {
    const old = JSON.parse(await readFile(file, "utf8").catch(() => "[]")) as unknown;
    if (!Array.isArray(old)) return;
    const ok = old.filter((n): n is Note & { at: number; channels: string[] } => !!n && typeof n.title === "string" && typeof n.at === "number");
    this.sent.unshift(...ok.map((n) => ({ title: n.title, body: String(n.body ?? ""), ...(typeof n.path === "string" ? { path: n.path } : {}), ...(typeof n.ref === "string" ? { ref: n.ref } : {}), ...(typeof n.resolved === "string" ? { resolved: n.resolved } : {}), at: n.at, channels: Array.isArray(n.channels) ? n.channels.filter((c) => typeof c === "string") : [] })));
    this.sent.splice(0, Math.max(0, this.sent.length - 50));
  }
  /** Writes the history a moment later (never the Approve / Deny buttons' one-time codes). */
  private saveHistory(): void {
    const file = this.opts.history;
    if (!file || this.saving) return;
    this.saving = setTimeout(() => {
      this.saving = undefined;
      const keep = this.sent.map((n) => ({ title: n.title, body: n.body, ...(n.path ? { path: n.path } : {}), ...(n.ref ? { ref: n.ref } : {}), ...(n.resolved ? { resolved: n.resolved } : {}), at: n.at, channels: n.channels }));
      void writeFileSafe(file, JSON.stringify(keep)).catch(() => undefined);
    }, 1000);
    this.saving.unref?.();
  }

  /** @returns A new long random topic, hard to guess. */
  static newTopic(): string {
    return `kesher-${randomBytes(12).toString("base64url")}`;
  }

  /**
   * Updates one notification in the KesherAI phone app only (live, or UnifiedPush when the phone is away): not the PC,
   * not ntfy, not the notifications list. For a note that changes often under the same `ref` (a task's progress).
   *
   * @param n - The note; `ref` is its id on the phone.
   * @returns Whether a phone got it.
   */
  async phone(n: Note): Promise<boolean> {
    this.emit(n);
    if (!this.opts.app || !this.opts.app.hasReceivers()) return false;
    // A progress update is a phone note by nature: only its category's switch can keep it off the phone.
    const st = this.settings();
    if (!phoneAllowed({ ...n, phone: true }, st.categories)) return false;
    // Quiet hours: only what needs the owner reaches the phone and watch (schedule-uses.ts).
    if (quietMutesNote({ ...n, phone: true }, st.quietHours, new Date())) return false;
    return this.opts.app.deliver(phoneMessage(this.withStop(n))).catch(() => false);
  }

  /**
   * Hands the watch's status line to the phone app, which passes it to the watch (watch-status-push.ts). Silent: it
   * shows nothing, so the quiet hours do not hold it back.
   *
   * @param status - The counts and the next schedule change.
   * @returns Whether a phone got it.
   */
  async sendStatus(status: WatchStatusMessage): Promise<boolean> {
    if (!this.opts.app?.hasReceivers()) return false;
    return this.opts.app.deliver({ t: "status", id: "watch-status", status }).catch(() => false);
  }

  /**
   * Gives a running task's note its "Stop task" button (one-time code, 15 minutes, the same code rules as every ask), or
   * takes it away when the note no longer asks for it (the task ended: its watch card is cleared).
   *
   * @param n - The note.
   * @returns The note, with the button when it should have one.
   */
  private withStop(n: Note): Note {
    const ref = n.ref;
    if (!n.stopTask || !ref || !this.stopTask) {
      this.endStop(ref);
      return n;
    }
    const group = `stop:${ref}`;
    // Keep the code a watch may be holding while it has 5 minutes left; then a new one.
    const kept = this.codes.live(group, 5 * 60_000);
    const code = kept?.code ?? this.codes.issue(group, [{ route: "quick-stop", taskId: n.stopTask }], ASK_CODE_MS, { title: askQuestionLine(n.title) })[0]!;
    this.stopRefs.add(ref);
    const label = askLabel("stop", this.lang());
    return { ...n, actions: [{ label, path: askButtonPath({ route: "quick-stop", taskId: n.stopTask }, code) }], ttl: kept?.ms ?? ASK_CODE_MS };
  }

  /**
   * Clears a task's progress note from the phone when no later note replaced it (inbox-progress.ts). A note with the
   * Stop button only: after the task's end note took its place, this does nothing.
   *
   * @param ref - The note's id.
   */
  progressEnd(ref: string): void {
    this.endStop(ref);
  }

  /** A task's note lost its Stop button (it ended, or the task is not running): voids the code and clears the watch's card. */
  private endStop(ref: string | undefined): void {
    if (!ref || !this.stopRefs.delete(ref)) return;
    this.codes.close(`stop:${ref}`);
    void this.opts.app?.deliver({ t: "clear", id: ref }).catch(() => undefined);
  }

  /**
   * Sends a notification to every channel that is on.
   *
   * @param n - The notification.
   * @param force - Send even when it would normally wait (the "send a test" button).
   * @returns The channels it went to.
   */
  async send(n: Note, force = false): Promise<string[]> {
    const s = this.settings();
    // A task's last note (done, failed) takes the Stop button of its progress note away.
    if (!n.stopTask) this.endStop(n.ref);
    // Background notes and categories switched off stay on this computer (still in its list); a test always goes.
    if (!force && !n.test && !n.computerOnly && !phoneAllowed(n, s.categories)) n = { ...n, computerOnly: true };
    // Quiet hours (schedule-uses.ts): the phone and the watch get only what needs the owner; the rest stays on this computer.
    if (!force && !n.test && !n.computerOnly && quietMutesNote(n, s.quietHours, new Date())) n = { ...n, computerOnly: true };
    const channels: string[] = [];
    const jobs: Array<Promise<unknown>> = [];
    if (s.desktop && this.opts.desktop) {
      jobs.push(Promise.resolve(this.opts.desktop(n.question ? { ...n, body: n.body ? `${n.question}\n${n.body}` : n.question } : n)).then((shown) => shown && channels.push("desktop"), () => undefined));
    }
    // The phone app first: when it got the note, ntfy is not sent too (one notification, not two).
    // The question line goes to the user's own devices; through ntfy only with "include text" on.
    const own: Note = n.question ? { ...n, body: n.body ? `${n.question}\n${n.body}` : n.question } : n;
    const pub: Note = s.includeText ? own : n;
    const inApp = this.opts.app && !n.computerOnly ? await this.opts.app.deliver(phoneMessage(own)).catch(() => false) : false;
    if (inApp) channels.push("app");
    // ntfy only when it is on, and only when the phone app did not get the note (a test follows the same rule:
    // it used to go through ntfy even with ntfy off, which looked as if the app's own notifications did not work).
    if (s.ntfy.enabled && s.ntfy.topic && !inApp && !n.computerOnly) {
      const base = this.opts.publicUrl?.();
      // ntfy's buttons reach a paired watch as they are, so a high-risk Approve is left out there (the tap opens the chat).
      const actions = n.ntfyButtons === false ? undefined : n.actions?.filter((a) => a.watch !== false);
      const headers: Record<string, string> = { Title: ascii(n.title), Priority: String(n.priority ?? 3) };
      if (n.tags?.length) headers.Tags = n.tags.join(",");
      if (base && n.path) headers.Click = `${base.replace(/\/$/, "")}/${n.path.replace(/^\//, "")}`;
      const server = s.ntfy.server.replace(/\/$/, "");
      const url = `${server}/${encodeURIComponent(s.ntfy.topic)}`;
      // With buttons: ntfy's JSON form (its headers cannot carry the buttons' addresses well).
      const json = !!base && !!actions?.length;
      const request: RequestInit =
        json && base && actions
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                topic: s.ntfy.topic,
                title: n.title,
                message: pub.body,
                priority: n.priority ?? 3,
                ...(n.tags?.length ? { tags: n.tags } : {}),
                ...(headers.Click ? { click: headers.Click } : {}),
                actions: actions.map((a) => ({ action: "http", label: a.label, url: `${base.replace(/\/$/, "")}/${a.path.replace(/^\//, "")}${a.path.includes("?") ? "&" : "?"}via=ntfy`, method: "POST", clear: true })),
              }),
            }
          : { method: "POST", headers, body: pub.body };
      jobs.push(
        (this.opts.fetch ?? fetch)(json ? server : url, { ...request, signal: AbortSignal.timeout(15_000) }).then(
          (r) => {
            if (!r.ok) throw new Error(`ntfy answered ${r.status}`);
            channels.push("phone");
          },
          (e: Error) => {
            if (force) throw e;
          },
        ),
      );
    }
    await Promise.all(jobs);
    this.sent.push({ ...n, at: Date.now(), channels });
    this.emit(n);
    if (this.sent.length > 50) this.sent.shift();
    this.saveHistory();
    return channels;
  }

  /**
   * Follows a conversation's events: remembers when work starts, notifies
   * when long work ends, and when the agent waits a minute for the user.
   *
   * @param convId - The conversation.
   * @param title - Its current title.
   * @param e - The event.
   * @param lastAnswer - The latest answer's text, for the notification.
   */
  onConversationEvent(convId: string, title: () => string, e: AgentEvent, lastAnswer: () => string | undefined): void {
    const s = this.settings();
    if (e.type === "note" && /^Stopped\.?$/.test(e.text)) this.stoppedBy.add(convId);
    if (e.type === "status") {
      if (e.status !== "waiting" && e.status !== "running") this.resolve(convId, e.status === "error" ? "ended with an error" : this.stoppedBy.has(convId) ? "stopped" : "finished");
      if (e.status === "running") {
        if (!this.started.has(convId)) this.started.set(convId, Date.now());
        this.clearWaiting(convId);
        return;
      }
      if (e.status === "waiting") return;
      const t0 = this.started.get(convId);
      this.started.delete(convId);
      this.clearWaiting(convId);
      if (t0 === undefined && this.stoppedBy.delete(convId)) return;
      const failed = e.status === "error";
      const fromPhone = this.askedFromPhone.delete(convId);
      const scheduled = this.scheduledRuns.delete(convId);
      if (scheduled) this.onScheduledEnd?.(convId, resultExcerpt(lastAnswer(), 200), e.status === "error" ? e.message ?? "error" : undefined);
      if (t0 === undefined) return;
      if (Date.now() - t0 < s.minSeconds * 1000) {
        // A short answer to a message written on the phone: the phone app alone gets it, like a messaging app
        // (it shows nothing while the app is open on screen). The computer's own notification, ntfy and the
        // list keep the "long work only" rule.
        if (fromPhone && !this.stoppedBy.delete(convId) && this.opts.app) {
          const text = s.includeText ? resultExcerpt(lastAnswer(), scheduled ? undefined : 200) : "";
          void this.opts.app.deliver(phoneMessage({ title: failed ? `Stopped with an error: ${title()}` : title(), body: text || (failed ? e.message ?? "Open KesherAI to see what happened." : "The answer is ready."), path: `#/c/${convId}` })).catch(() => undefined);
        }
        return;
      }
      // Stopped by the user is not "Done" (found on the phone: a stopped run said "Done… Finished after 2 min").
      const stopped = this.stoppedBy.delete(convId) && !failed;
      if (stopped) return;
      // A task-inbox agent run sends its own end notice (done, partial, limit reached…): a "Done" here would contradict
      // it (found on the phone: "OpenCode Go reached its limit" next to "Done… Finished after 3 min").
      if (isInboxRunTitle(title())) return;
      const text = s.includeText ? resultExcerpt(lastAnswer(), scheduled ? undefined : 200) : "";
      void this.send({
        phone: true,
        category: "chats",
        title: failed ? `Stopped with an error: ${title()}` : `Done: ${title()}`,
        body: text || (failed ? e.message ?? "Open KesherAI to see what happened." : `Finished after ${minutes(Date.now() - t0)}.`),
        path: `#/c/${convId}`,
        tags: [failed ? "warning" : "white_check_mark"],
      }).catch(() => undefined);
      return;
    }
    if ((e.type === "approval_request" || e.type === "question") && s.waiting) {
      this.clearWaiting(convId);
      // A browser or computer action counts as denied after 5 minutes: its note comes sooner (Phase 7), and not at
      // all while a screen (the phone's live view, the card on screen) already shows it.
      const control = e.type === "approval_request" ? e.control : undefined;
      const t = setTimeout(() => {
        this.waiting.delete(convId);
        if (control && this.opts.watching?.(convId)) return;
        const approval = e.type === "approval_request";
        // The desktop's risk verdict (approval-broker.ts): only classifies the step's strings, never runs anything.
        const verdict = e.type === "approval_request" ? classifyApproval(e, !!askRisk(e)) : undefined;
        const what = approval ? (s.includeText && e.preview ? `${e.name}: ${e.preview.replace(/\s+/g, " ").slice(0, 160)}` : e.name) : "";
        // The site or app and the target, only when notes may carry text (otherwise just "the browser" / "the computer").
        const where = control ? (s.includeText ? [control.verb, control.target, control.site ?? control.app].filter(Boolean).join(" · ").slice(0, 160) : control.kind === "browser" ? "the browser" : "the computer") : "";
        const lang = this.lang();
        void this.ask({
          kind: approval ? "approve" : "choose",
          title: `${askLine("waitingTitle", lang)}: ${title()}`,
          // A sub-agent's step names it (its own "waits for you" note is not sent for an approval: onHelperAsk).
          body: approval
            ? lang === "en"
              ? `${e.helper ? `The sub-agent "${e.helper.title}"` : "The agent"} needs your approval to go on (${control ? where : what}).${control ? " No answer in 5 minutes counts as denied." : ""}`
              : `${e.helper ? `תת-הסוכן "${e.helper.title}"` : "הסוכן"} צריך את האישור שלך כדי להמשיך (${control ? where : what}).${control ? " בלי תשובה תוך 5 דקות זה נחשב סירוב." : ""}`
            : askLine("questionBody", lang),
          // The question itself: the step's one-line purpose (a download's size, a command's why), or the asked question.
          question: approval ? `${e.name}: ${e.purpose || e.reason}` : e.question,
          // An approval opens the inbox on that item (Allow / Deny there; W4). A question, and a browser or computer
          // step, open the chat: its card shows the whole step, in context.
          path: approval && !control ? `#/inbox?item=${encodeURIComponent(e.requestId)}` : `#/c/${convId}`,
          ref: convId,
          buttons: chatAskButtons(convId, e, this.lang()),
          ...(approval && verdict ? { approval: { taskId: convId, step: e.requestId, verdict } } : {}),
          ...(askRisk(e) || verdict?.level === "HIGH" ? { risk: "high" as const } : {}),
        }).catch(() => undefined);
      }, (control ? controlNoteDelay(s.waitingSeconds) : s.waitingSeconds) * 1000);
      t.unref?.();
      this.waiting.set(convId, t);
      return;
    }
    if (e.type === "approval_result" || e.type === "answer") {
      this.clearWaiting(convId);
      this.resolve(convId, e.type === "answer" ? "answered" : e.decision === "allow" || e.decision === "always" ? "approved" : e.decision === "expired" ? "expired" : "denied");
    }
  }

  /** Helper runs waiting for the user: the timer before the note, then the note's ref (to clear it). */
  private readonly helperAsks = new Map<string, NodeJS.Timeout | true>();

  /**
   * A chat's helper (sub-agent) ended: a background one that finished or failed notifies, on this computer and on
   * the phone (category "bigTasks", so the completion of background work reaches the person waiting for it; a
   * foreground one is part of the chat's own answer, which notifies by itself). Stopped runs, short runs and the
   * "Agents" setting off: none. A tap opens the chat at that helper (`#/c/<chat>/h/<run>`).
   *
   * @param run - The run as it ended, with its chat.
   * @param chatTitle - The chat's title.
   */
  onHelperEnd(run: HelperRunInfo & { chatId: string }, chatTitle: string): void {
    this.onHelperAnswered(run);
    const s = this.settings();
    if (s.agents === false || !run.background || (run.state !== "done" && run.state !== "failed")) return;
    const took = (run.endedAt ?? Date.now()) - (run.startedAt ?? run.queuedAt);
    if (took < s.minSeconds * 1000) return;
    const he = hebrewOr(isHebrew(`${chatTitle} ${run.title}`));
    const failed = run.state === "failed";
    const text = s.includeText && !failed ? (run.report ?? "").replace(/\s+/g, " ").trim().slice(0, 200) : "";
    const used = run.usage ? ` · ${tokens(run.usage.input + run.usage.output)}${he ? " טוקנים" : " tokens"}` : "";
    void this.send({
      title: failed ? (he ? `סוכן משנה נכשל: ${run.title}` : `Sub-agent failed: ${run.title}`) : he ? `סוכן משנה סיים: ${run.title}` : `Sub-agent done: ${run.title}`,
      body: failed
        ? `${chatTitle} · ${(run.error ?? (he ? "פתחו את הצ׳אט כדי לראות מה קרה." : "Open the chat to see what happened.")).slice(0, 160)}`
        : text || `${chatTitle} · ${run.model} · ${he ? `אחרי ${minutes(took, true)}` : `after ${minutes(took)}`}${used}`,
      path: helperPath(run),
      // Its own note on the phone (not the chat's: that one is the chat's own answer): category "bigTasks" (on by
      // default) is what lets the completion of background work reach the phone; without a category it stayed quiet.
      category: "bigTasks",
      phone: true,
      ref: `helper-${run.id}`,
      tags: [failed ? "warning" : "white_check_mark"],
    }).catch(() => undefined);
  }

  /**
   * A chat's helper waits for the user (a yes/no on its card, or "Run this in Antigravity?"): after the "waiting"
   * delay, if it still waits, a notification that opens the chat at that helper. Off with "Agents" or "waiting" off.
   *
   * @param run - The run as it started waiting, with its chat.
   * @param chatTitle - The chat's title.
   */
  onHelperAsk(run: HelperRunInfo & { chatId: string }, chatTitle: string): void {
    const s = this.settings();
    // An approval of one of its steps is in its chat, and that chat's own note (with Approve / Deny) is sent for it.
    if (s.agents === false || !s.waiting || this.helperAsks.has(run.id) || run.approval) return;
    const t = setTimeout(() => {
      this.helperAsks.set(run.id, true);
      const he = hebrewOr(isHebrew(`${chatTitle} ${run.title}`));
      void this.send({
        phone: true,
        category: "approvals",
        title: he ? `סוכן משנה מחכה לך: ${run.title}` : `A sub-agent waits for you: ${run.title}`,
        body: `${chatTitle} · ${he ? "ענו בכרטיס שלו בצ׳אט." : "Answer on its card in the chat."}`,
        path: helperPath(run),
        ref: `helper-${run.id}`,
        tags: ["raised_hand"],
        priority: 4,
      }).catch(() => undefined);
    }, s.waitingSeconds * 1000);
    t.unref?.();
    this.helperAsks.set(run.id, t);
  }

  /**
   * A helper's wait ended (answered, stopped or ended): no note if it was not sent yet, else it is marked answered.
   *
   * @param run - The run.
   */
  onHelperAnswered(run: Pick<HelperRunInfo, "id" | "state">): void {
    const w = this.helperAsks.get(run.id);
    if (w === undefined) return;
    this.helperAsks.delete(run.id);
    if (w === true) this.resolve(`helper-${run.id}`, run.state === "stopped" ? "stopped" : "answered");
    else clearTimeout(w);
  }

  /** Chats whose running turn was asked from a phone (a paired device): their answer notifies the phone even when short. */
  private readonly askedFromPhone = new Set<string>();

  /**
   * A message was sent to a chat from a paired device (not from the computer itself).
   *
   * @param convId - The conversation.
   */
  messageFromPhone(convId: string): void {
    this.askedFromPhone.add(convId);
  }

  /** Called when a scheduled run's turn ends: the chat, a short redacted excerpt of its answer, and the error when it failed. */
  onScheduledEnd?: (convId: string, excerpt: string, error?: string) => void;

  /** Chats whose running turn is a scheduled run: its notification carries a short, redacted excerpt of the answer. */
  private readonly scheduledRuns = new Set<string>();

  /**
   * A scheduled task is about to run in a chat: the phone hears when it ends, however short, with a short excerpt.
   *
   * @param convId - The conversation the run goes into.
   */
  scheduledRun(convId: string): void {
    this.scheduledRuns.add(convId);
    this.askedFromPhone.add(convId);
  }

  /** Marks a chat's open "waiting" notes as ended, so the list and the 🔔 do not keep asking. */
  private resolve(convId: string, how: string): void {
    // Its buttons stop working: a late tap is told "Already answered".
    this.codes.close(convId);
    let changed = false;
    for (const n of this.sent) {
      if (n.ref !== convId || n.resolved) continue;
      n.resolved = how;
      changed = true;
    }
    // Like messaging apps clearing what was read elsewhere: the phone removes this chat's waiting notification.
    if (changed) void this.opts.app?.deliver({ t: "clear", id: convId }).catch(() => undefined);
    if (changed) this.saveHistory();
  }

  /**
   * Notifies (this computer and the phone) when a big download finishes or fails: see {@link downloadNote}. Off with
   * the "Notify when big downloads end" setting.
   *
   * @param job - The download as it is now.
   */
  onDownload(job: DownloadEnd & { id: string }): void {
    if (this.settings().bigDownloads === false) return;
    const note = downloadNote(job);
    if (note) void this.send({ ...note, phone: true }).catch(() => undefined);
  }

  /**
   * Sends an ask notification: the question line (made safe by askQuestionLine) and up to 3 one-time buttons. Buttons
   * are left out when no phone can press them (no phone app connected and no internet link), when an answer path is
   * missing, and for Approve / Deny when "Approve / Deny buttons" is off; ntfy gets buttons only with that setting on.
   *
   * @param a - The ask.
   * @returns The channels it went to.
   */
  async ask(a: AskSpec): Promise<string[]> {
    const s = this.settings();
    const group = a.group ?? a.ref;
    // The phone app sends its buttons to this computer itself, so it needs no internet link.
    const reach = !!this.opts.publicUrl?.() || !!this.opts.app?.hasReceivers();
    const allowed = reach && (a.kind !== "approve" || s.approveButtons) && a.buttons.length <= MAX_ASK_BUTTONS && a.buttons.every((b) => this.canAnswer(b.action));
    // The approval broker: a HIGH or blocked step may only be denied from another device (Approve is at the desktop),
    // and the buttons work as long as the signed challenge does (120 s), then the desktop card decides.
    const brokered = this.opts.broker && a.approval ? { broker: this.opts.broker, ...a.approval } : undefined;
    const buttons = brokered && !remoteMayApprove(brokered.verdict) ? a.buttons.filter((b) => !watchHidden(b.action)) : a.buttons;
    const ms = brokered ? Math.min(a.ms ?? brokered.broker.ttlMs, brokered.broker.ttlMs) : a.ms;
    let actions: Note["actions"];
    if (allowed && buttons.length) {
      const challenge = brokered ? (await brokered.broker.issue(brokered.taskId, brokered.step, brokered.verdict)).token : undefined;
      const codes = this.codes.issue(group, buttons.map((b) => b.action), ms, { title: askQuestionLine(a.question) || askQuestionLine(a.title), ...(a.risk ? { risk: a.risk } : {}), ...(challenge ? { challenge } : {}) });
      // A high-risk Approve is never one tap on a wrist (a sleeve, a bump): the watch gets Deny and "Open on phone".
      actions = buttons.map((b, i) => ({ label: b.label, path: askButtonPath(b.action, codes[i]!), ...(a.risk === "high" && watchHidden(b.action) ? { watch: false as const } : {}) }));
    } else this.codes.close(group);
    if (group !== a.ref) this.askRefs.set(group, a.ref);
    // A brokered approval's line is the verdict's summary (at most 80 characters, what a watch shows).
    const question = brokered ? approvalSummary(brokered.verdict, askQuestionLine(a.question)) : askQuestionLine(a.question);
    return this.send({
      phone: true,
      // A "Run this task?" ask is a task to run; every other ask waits for an approval or an answer.
      category: a.kind === "run" ? "tasks" : "approvals",
      title: a.title,
      body: a.body,
      path: a.path,
      ref: a.ref,
      tags: ["raised_hand"],
      priority: 4,
      ...(question ? { question } : {}),
      ...(actions ? { actions, ntfyButtons: s.approveButtons, ttl: Math.max(0, Math.min(ms ?? ASK_CODE_MS, ASK_CODE_MS)) } : {}),
      ...(a.risk ? { risk: a.risk } : {}),
      ...(a.probe ? { test: true, probe: a.probe } : {}),
    }, !!a.probe);
  }

  /**
   * An ask was answered (here, on the hub, on the PC) or ended: its buttons stop working and its notification is
   * cleared on the phone.
   *
   * @param group - The ask's group (see {@link AskSpec.group}).
   * @param how - How it ended, for the notifications list.
   */
  askAnswered(group: string, how = "answered"): void {
    this.codes.close(group);
    const ref = this.askRefs.get(group) ?? group;
    this.askRefs.delete(group);
    this.resolve(ref, how);
  }

  /** @returns The phone app's language for button labels; before it said, the interface's (Hebrew until either did). */
  lang(): AskLang {
    return (this.opts.lang?.() ?? chosenLang()) === "en" ? "en" : "he";
  }

  /** Whether this computer can carry out a button's action. */
  private canAnswer(a: AskAction): boolean {
    if (a.route === "quick-approve") return !!this.opts.decide;
    if (a.route === "quick-answer") return !!this.opts.answer;
    if (a.route === "quick-stop") return !!this.stopTask;
    // The watch test's own button ("Got it") needs no inbox: it only proves the answer path works.
    if (a.route === "quick-cancel" && a.requestId.startsWith(WATCH_TEST_PREFIX)) return true;
    return !!this.runAnswer;
  }

  /**
   * A notification's button was pressed: uses its one-time code (once, on its own route, within 15 minutes) and
   * answers through the same path as the card on screen (an approval, an ask_user answer, the inbox's answerRun).
   *
   * @param route - The route the press came in on.
   * @param code - The button's code.
   * @param decision - quick-approve's `?d=` (must match the code).
   * @param from - Where the press came from (the watch, the phone app, ntfy), for the answers log.
   * @returns "ok", "answered" (used before or answered elsewhere: the phone is told "Already answered"), or "gone".
   */
  async quickAsk(route: AskRoute, code: string, decision?: string, from: AnswerSource = { via: "other" }): Promise<QuickResult> {
    const t = this.codes.take(code, route, decision);
    if (typeof t === "string") return t;
    const a = t.action;
    if (a.route === "quick-cancel" && a.requestId.startsWith(WATCH_TEST_PREFIX)) {
      this.askAnswered(a.requestId);
      return "ok";
    }
    // A brokered approval counts only when its signed challenge checks out (approval-broker.ts): signature, this chat
    // and step, not expired, nonce unused (spent now), and never a remote Approve of a HIGH step.
    const challenge = t.meta?.challenge;
    if (a.route === "quick-approve" && challenge !== undefined) {
      const v = this.opts.broker ? await this.opts.broker.verify(challenge, a.decision, "remote", { taskId: a.convId, step: a.requestId }) : "store-error";
      if (v !== "ok") {
        void this.opts.answers?.record(answerRecordOf(a, t.meta, from, false)).catch(() => undefined);
        return "desktop";
      }
    }
    const r = await this.carryOut(a);
    // The answers log: what was answered, from where, how risky (never the step's text).
    void this.opts.answers?.record(answerRecordOf(a, t.meta, from, r === "ok")).catch(() => undefined);
    return r;
  }

  /** @returns The answers log's records, newest first (empty when this notifier keeps none). */
  async answersRecent(): Promise<AskAnswerRecord[]> {
    return (await this.opts.answers?.recent()) ?? [];
  }

  /** Carries out a used button's action through the same path as the card on screen. */
  private async carryOut(a: AskAction): Promise<QuickResult> {
    let ok = false;
    if (a.route === "quick-approve") ok = !!(await this.opts.decide?.(a.convId, a.requestId, a.decision).catch(() => false));
    else if (a.route === "quick-answer") ok = !!(await this.opts.answer?.(a.convId, a.questionId, a.text).catch(() => false));
    else if (a.route === "quick-stop") ok = !!(await this.stopTask?.(a.taskId).catch(() => false));
    else ok = !!(await this.runAnswer?.(a.requestId, a.route === "quick-run" ? "allow" : "deny", "notification").catch(() => false));
    // Nothing waited any more: it was answered or ended elsewhere a moment ago.
    return ok ? "ok" : "answered";
  }

  /**
   * Answers an approval from a notification's button. Each code works once, for one request, for 15 minutes.
   *
   * @param code - The button's code.
   * @param decision - Approve or deny (must be the button's own).
   * @returns Whether a waiting request was answered.
   */
  async quickDecide(code: string, decision: "allow" | "deny"): Promise<boolean> {
    return (await this.quickAsk("quick-approve", code, decision)) === "ok";
  }

  private clearWaiting(convId: string) {
    clearTimeout(this.waiting.get(convId));
    this.waiting.delete(convId);
  }

  /** Stops the timers. */
  close(): void {
    for (const t of this.waiting.values()) clearTimeout(t);
    this.waiting.clear();
  }
}

function minutes(ms: number, he = false): string {
  const m = Math.round(ms / 60_000);
  if (he) return m < 1 ? `${Math.round(ms / 1000)} שניות` : m < 60 ? `${m} דק׳` : `${Math.floor(m / 60)} שע׳ ${m % 60} דק׳`;
  return m < 1 ? `${Math.round(ms / 1000)} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Whether a notification about this text should be in Hebrew (the chat's or the task's words are). */
function isHebrew(text: string): boolean {
  return /[\u0590-\u05ff]/.test(text);
}

/** A token count in a few characters: 950, 12.3k, 250k, 1.2M. */
export function tokens(n: number): string {
  return n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k` : `${(n / 1_000_000).toFixed(1)}M`;
}

/** Where a helper's notification opens: its chat, at that helper (the phone opens its sheet). */
export function helperPath(run: { chatId: string; id: string }): string {
  return `#/c/${run.chatId}/h/${run.id}`;
}

/** HTTP headers must be plain text; ntfy reads UTF-8 titles sent as RFC 2047. */
function ascii(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

/**
 * Whether a conversation is a task-inbox agent run (its title starts with the agent's mark).
 *
 * @param title - The conversation's title.
 * @returns True for an inbox run.
 */
export function isInboxRunTitle(title: string): boolean {
  // 11.12: GhostCLI's and Gemini code's run chats too (each failed GhostCLI attempt sent "Stopped with an error" to the phone).
  return /^(?:◈ OpenCode Go|👻 GhostCLI|✧ Gemini code) · /u.test(title);
}

/** A chat event that waits for the user: an approval card or an ask_user question. */
type ChatAsk = Extract<AgentEvent, { type: "approval_request" }> | Extract<AgentEvent, { type: "question" }>;

/**
 * The buttons of a chat's ask: Approve / Deny for an approval card; Continue / Cancel for a sign-in card; the options of
 * an ask_user question when there are 1 to 3 of them (more, a multi-question card or a folder-access ask: none, the
 * tap opens the chat, where the whole card is).
 *
 * @param convId - The chat.
 * @param e - Its waiting event.
 * @param lang - The phone's language for the labels.
 * @returns The buttons.
 */
export function chatAskButtons(convId: string, e: ChatAsk, lang: AskLang | undefined): AskSpec["buttons"] {
  if (e.type === "approval_request") {
    return [
      { label: askLabel("approve", lang), action: { route: "quick-approve", convId, requestId: e.requestId, decision: "allow" } },
      { label: askLabel("deny", lang), action: { route: "quick-approve", convId, requestId: e.requestId, decision: "deny" } },
    ];
  }
  const answer = (text: string, label: string) => ({ label, action: { route: "quick-answer" as const, convId, questionId: e.questionId, text } });
  if (e.kind === "signin") return [answer("continue", askLabel("continue", lang)), answer("cancel", askLabel("cancel", lang))];
  if (e.kind || e.items?.length || !e.options?.length || e.options.length > MAX_ASK_BUTTONS) return [];
  // The label is made safe like the question (the answer sent back is the option itself, never shown elsewhere).
  return e.options.map((o) => answer(o, askQuestionLine(o).slice(0, 40) || "…"));
}

/**
 * How risky an ask is to answer from a watch (research 2026-11-30, watch approvals): "high" for what only the user
 * may approve (hub-approvals.ts userOnlyApproval: a dangerous command such as a delete or a force push, letting the
 * model use an app, a bank, mail or payment site, an upload) and for every browser or computer step (its picture
 * cannot be seen on a wrist). An ask_user question is never high.
 *
 * @param e - The chat's ask.
 * @returns "high", or undefined.
 */
export function askRisk(e: ChatAsk): "high" | undefined {
  if (e.type !== "approval_request") return undefined;
  return e.control || userOnlyApproval({ tool: e.name, reason: e.reason }) ? "high" : undefined;
}

/** Whether a button stays off a watch for a high-risk ask: the ones that say yes (Approve, Run, Continue). */
function watchHidden(a: AskAction): boolean {
  if (a.route === "quick-approve") return a.decision === "allow";
  if (a.route === "quick-answer") return a.text !== "cancel";
  return a.route === "quick-run";
}

/**
 * The buttons of an inbox ask (an Antigravity or Claude Code task waiting for Run, or a chat's message to Antigravity):
 * "▶ Run" and "Not now", both for exactly this ask.
 *
 * @param requestId - The ask.
 * @param lang - The phone's language for the labels.
 * @returns The buttons.
 */
export function inboxAskButtons(requestId: string, lang: AskLang | undefined): AskSpec["buttons"] {
  return [
    { label: askLabel("run", lang), action: { route: "quick-run", requestId } },
    { label: askLabel("notNow", lang), action: { route: "quick-cancel", requestId } },
  ];
}
