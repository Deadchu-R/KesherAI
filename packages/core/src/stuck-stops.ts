import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { cleanStuckRecords, stuckStopLine, STUCK_RECENT_MAX, type StuckStopRecord } from "@kesher/shared";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import type { ResumeItem } from "./resume-board.js";

/**
 * The record of "stop what is stuck" (shared stuck-stop.ts; WORK_LIST 0a item 09): every stop for no progress, of a
 * chat turn or an agent task, is kept here (the last {@link STUCK_RECENT_MAX}, in `stuck-stops.json`), told once to
 * the lead channel ("for Claude") and, when it waits for the owner, once to the phone, and put on the "Continue what
 * was running" card so it can be brought back. A task that went back to the queue by itself is only kept and told to
 * the lead channel: nothing waits for the owner, so the phone stays quiet.
 */

/** What the record tells and where it puts the stop. */
export interface StuckStopsDeps {
  /** The data file (`<data>/stuck-stops.json`). */
  file: string;
  /** A phone note (Notifier.send through the task category); absent: none. */
  phone?: (title: string, body: string, path: string) => void;
  /** The lead channel for Claude (lead-inbox.ts `send`); absent: none. */
  lead?: (kind: string, text: string) => void;
  /** Puts an item on the "Continue what was running" card (ResumeBoard.push); absent: none. */
  resume?: (item: ResumeItem) => void;
  /** The owner's language for the phone note. */
  lang?: () => "he" | "en";
}

/** The record. One per server. */
export class StuckStops {
  private list: StuckStopRecord[] = [];
  private loaded?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  /** Stops already told (kind:ref:at), so one stop is never sent twice. */
  private readonly told = new Set<string>();

  /** @param d - Where the record is kept and whom it tells. */
  constructor(private readonly d: StuckStopsDeps) {}

  /** @returns The stops kept, newest first. */
  async recent(): Promise<StuckStopRecord[]> {
    await this.load();
    return [...this.list];
  }

  /**
   * Keeps one stop and tells it once (lead channel always; the phone and the card only when it waits for the owner).
   *
   * @param r - The stop.
   * @returns False when this stop was already recorded.
   */
  async record(r: StuckStopRecord): Promise<boolean> {
    const key = `${r.kind}:${r.ref}:${r.at}`;
    if (this.told.has(key)) return false;
    this.told.add(key);
    await this.load();
    const rec: StuckStopRecord = { ...r, title: r.title.slice(0, 120) || r.ref };
    this.list = [rec, ...this.list].slice(0, STUCK_RECENT_MAX);
    void this.write();
    this.d.lead?.("stuck-stop", `${stuckStopLine(rec, "en")} (${rec.kind} ${rec.ref})`);
    if (rec.outcome === "waits") {
      const lang = this.d.lang?.() ?? "en";
      const path = rec.kind === "chat" ? `#/c/${rec.ref}` : "#/task-inbox";
      this.d.phone?.(lang === "he" ? "נעצר: אין התקדמות" : "Stopped: no progress", stuckStopLine(rec, lang), path);
      this.d.resume?.(resumeItemOf(rec));
    }
    return true;
  }

  private load(): Promise<void> {
    this.loaded ??= readFile(this.d.file, "utf8").then(
      (t) => {
        this.list = cleanStuckRecords(JSON.parse(t));
      },
      () => undefined,
    ).catch(() => undefined);
    return this.loaded;
  }

  private write(): Promise<void> {
    const text = JSON.stringify(this.list);
    this.writes = this.writes.then(async () => {
      await mkdir(dirname(this.d.file), { recursive: true }).catch(() => undefined);
      const tmp = uniqueTmp(this.d.file);
      await writeFile(tmp, text, "utf8");
      await replaceFile(tmp, this.d.file);
    }).catch(() => undefined);
    return this.writes;
  }
}

/**
 * The "Continue what was running" item for a stop that waits: a chat goes through the chat area (its Continue tells
 * the model to check what was done, chat resume), a task through the task inbox area (Continue = Run here, or the
 * usual ask from the phone).
 *
 * @param r - The stop.
 */
export function resumeItemOf(r: StuckStopRecord): ResumeItem {
  const detail = `Stopped: no progress for ${r.minutes} min`;
  return r.kind === "chat"
    ? { id: `chat:${r.ref}`, source: "chat", kind: "chat", title: r.title, detail, at: new Date(r.at).toISOString(), auto: false, link: `#/c/${r.ref}`, ref: r.ref }
    : { id: `inbox:${r.ref}`, source: "inbox", kind: "inbox", title: r.title, detail, at: new Date(r.at).toISOString(), auto: false, link: "#/task-inbox", ref: r.ref };
}
