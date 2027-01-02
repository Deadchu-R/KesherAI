/**
 * The PC's side of the lead session and updates (shared/lead-session.ts; 14.12, when the midnight install-when-free cut
 * off the Claude Code session that led the night). Life signs are the lead's tool calls on KesherAI's MCP server
 * and through the cloud connector, quick answers aside ({@link LeadSession.seen}, routes/mcp-server.ts, hub-connector.ts). The update waiter reads {@link LeadSession.hold}; before any restart
 * the resume board asks {@link LeadSession.beforeRestart} to write the resume note; after the start
 * {@link LeadSession.tick} (every minute) tells the lead in its channel that KesherAI is back, and starts it again with
 * its plan when it does not come back by itself. While an update waits (the drain), an active lead is told once to finish
 * its current item and start no new one.
 */
import { readFile, rm } from "node:fs/promises";
import { leadHoldOf, leadResumeMessage, leadResumeNoteOf, leadResumePrompt, leadResumeStep, type LeadHold, type LeadResumeNote, type LeadResumeStep, type HasFile } from "@kesher/shared";
import { fromHe } from "./ui-lang.js";
import { writeFileSafe } from "./replace-file.js";

/** What the lead session uses. */
export interface LeadSessionDeps {
  /** The resume note's file (absent: memory only, as in tests). */
  file?: string;
  /** The clock (ms). */
  now?: () => number;
  /** Posts a line in the lead channel (lead-inbox.ts). */
  post?: (text: string) => void;
  /** Starts the lead again with `prompt` (a headless Claude Code run); rejects when it cannot start. */
  wake?: (prompt: string) => Promise<void>;
  /** The files of the project the lead works in (unset: every named document is taken to be there). */
  hasFile?: HasFile;
  /** Tells the owner (phone and PC). */
  notify?: (text: string) => void;
  /** True while a ready update waits for a free moment (update-drain.ts). */
  draining?: () => boolean;
  /**
   * While kesherd runs the lead session (kesherd-work.ts): has it write the resume note, which is its file then.
   * Undefined: the note is written here.
   */
  elsewhere?: (reason: string, lastSeen: number | undefined) => Promise<unknown> | undefined;
}

/** The text an active lead gets once while an update waits for it. */
export const LEAD_DRAIN_TEXT =
  "An update is waiting for a free moment. Finish your current item, then pause before starting the next one (do not call KesherAI for a few minutes). KesherAI installs it, restarts, and tells you here when it is back; if you do not come back, it starts a new lead session with your plan. It installs anyway after two hours.";

/** The lead session's life signs, its hold on updates and its resume after a restart. */
export class LeadSession {
  private lastSeen?: number;
  private note?: LeadResumeNote;
  private loaded = false;
  private readonly startedAt: number;
  private readonly now: () => number;
  private drainTold = false;
  private look?: ReturnType<typeof setInterval>;

  /** @param d - The file, the clock, the channel, the wake, the notice and the drain flag. */
  constructor(private readonly d: LeadSessionDeps = {}) {
    this.now = d.now ?? Date.now;
    this.startedAt = this.now();
  }

  /** Reads the resume note once (a missing or broken file is no note). */
  async load(): Promise<this> {
    if (this.d.file && !this.loaded) {
      const raw = JSON.parse(await readFile(this.d.file, "utf8").catch(() => "null")) as Partial<LeadResumeNote> | null;
      if (raw && typeof raw.at === "number" && typeof raw.lastSeen === "number" && typeof raw.reason === "string") {
        this.note = { at: raw.at, lastSeen: raw.lastSeen, reason: raw.reason.slice(0, 40), ...(typeof raw.version === "string" ? { version: raw.version.slice(0, 40) } : {}) };
      }
    }
    this.loaded = true;
    return this;
  }

  /**
   * A life sign of the lead (a tool call on KesherAI's MCP server). Cheap: memory only.
   *
   * @param at - When (ms); default now.
   */
  seen(at = this.now()): void {
    this.lastSeen = at;
  }

  /**
   * Starts the lead again now (the night watchdog). Counts as life from now, so a run that just started is not taken
   * for a dead lead; a start that fails puts the last life sign back.
   *
   * @param prompt - What the new lead is told.
   */
  async restart(prompt: string): Promise<void> {
    if (!this.d.wake) throw new Error("no way to start the lead on this PC");
    const was = this.lastSeen;
    this.lastSeen = this.now();
    try {
      await this.d.wake(prompt);
    } catch (e) {
      this.lastSeen = was;
      throw e;
    }
  }

  /** When the lead last called KesherAI (ms), if since this start. */
  last(): number | undefined {
    return this.lastSeen;
  }

  /**
   * Whether the lead holds an update now.
   *
   * @param waitingSince - When the update started waiting for a free moment (ms), if it waits.
   * @returns none, active or capped (shared `leadHoldOf`).
   */
  hold(waitingSince?: number): LeadHold {
    return leadHoldOf(this.lastSeen, this.now(), waitingSince);
  }

  /** The note waiting from before the restart, if any (for the tests and the status). */
  pendingNote(): LeadResumeNote | undefined {
    return this.note ? { ...this.note } : undefined;
  }

  /**
   * Before a restart (an update, "Stop everything and update now", a restart or a shutdown): writes the resume note when
   * the lead works now. A note already waiting from an earlier close is kept when the lead has not come back since.
   *
   * @param reason - Why KesherAI closes.
   * @param version - The version being installed, when known.
   * @returns The note written, or undefined.
   */
  async beforeRestart(reason: string, version?: string): Promise<LeadResumeNote | undefined> {
    const other = this.d.elsewhere?.(reason, this.lastSeen);
    if (other) {
      await other;
      return undefined;
    }
    await this.load();
    const fresh = leadResumeNoteOf(this.lastSeen, this.now(), reason, version);
    if (!fresh) return this.note;
    this.note = fresh;
    if (this.d.file) await writeFileSafe(this.d.file, JSON.stringify(fresh)).catch(() => undefined);
    return fresh;
  }

  private async clear(): Promise<void> {
    delete this.note;
    if (this.d.file) await rm(this.d.file, { force: true }).catch(() => undefined);
  }

  /**
   * Starts the repeating look ({@link tick}); a second call replaces the first. The timer does not keep the process up.
   *
   * @param everyMs - How often to look (the server uses one minute).
   */
  start(everyMs = 60_000): void {
    this.stop();
    this.look = setInterval(() => void this.tick().catch((e: Error) => console.warn(`[lead] look failed: ${e.message}`)), everyMs);
    this.look.unref?.();
  }

  /** Stops the repeating look (the server's close), so no tick runs against closed services. */
  stop(): void {
    if (this.look) clearInterval(this.look);
    this.look = undefined;
  }

  /** @returns Whether the repeating look is running (tests). */
  looking(): boolean {
    return this.look !== undefined;
  }

  /**
   * One look (every minute): the drain notice, and the resume after the start (tell the lead, or start it again).
   *
   * @returns What the resume step decided, for logs and tests.
   */
  async tick(): Promise<LeadResumeStep> {
    await this.load();
    const now = this.now();
    // The drain notice: once per wait, only to a lead that works now.
    const draining = this.d.draining?.() ?? false;
    if (!draining) this.drainTold = false;
    else if (!this.drainTold && leadHoldOf(this.lastSeen, now) === "active") {
      this.drainTold = true;
      this.d.post?.(LEAD_DRAIN_TEXT);
    }
    const note = this.note;
    const step = leadResumeStep(note, this.startedAt, now, this.lastSeen);
    if (!note || step === "none" || step === "wait") return step;
    if (step === "expired") {
      await this.clear();
      return step;
    }
    if (step === "alive") {
      this.d.post?.(leadResumeMessage(note, "alive"));
      await this.clear();
      return step;
    }
    // resume: drop the note first, so a failing wake is not retried every minute.
    await this.clear();
    try {
      if (!this.d.wake) throw new Error("no way to start the lead on this PC");
      // Counts as life from now: a run that just started is not taken for a dead lead.
      this.lastSeen = now;
      await this.d.wake(leadResumePrompt(note, this.d.hasFile));
      this.d.post?.(leadResumeMessage(note, "resume"));
      this.d.notify?.(fromHe("שיחת הניהול נקטעה בהפעלה מחדש — KesherAI הפעיל אותה שוב עם התוכנית.", "The restart cut off the lead chat: KesherAI started it again with the plan."));
    } catch (e) {
      delete this.lastSeen;
      this.d.notify?.(fromHe(`שיחת הניהול נקטעה בהפעלה מחדש ולא הצלחתי להפעיל אותה שוב: ${String((e as Error).message ?? e).slice(0, 160)}`, `The restart cut off the lead chat and it could not be started again: ${String((e as Error).message ?? e).slice(0, 160)}`));
    }
    return step;
  }
}
