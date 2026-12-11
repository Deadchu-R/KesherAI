import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ASK_ANSWER_TITLE_MAX, cleanAskAnswers, type AskAnswerKind, type AskAnswerRecord, type AskAnswerVia } from "@kesher/shared";
import type { AskAction, AskMeta } from "./ask-note.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/**
 * The answers log (shared ask-answers.ts; WORK_LIST 0c): every ask answered from a notification's one-time button
 * (watch, phone app, ntfy) is kept in `<data>/ask-answers.json`, the last 50 of 30 days (shared ASK_ANSWERS_MAX). The
 * Notifier records each use of a code (notify.ts quickAsk); Settings › Watch, the chat's watch card and the
 * `device_answers_status` tool read it through `GET /api/notifications/answers`.
 */
export class AskAnswers {
  private list: AskAnswerRecord[] = [];
  private loaded?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();

  /**
   * @param file - The data file (`<data>/ask-answers.json`).
   * @param now - The clock (tests move it).
   */
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  /** @returns The answers kept, newest first. */
  async recent(): Promise<AskAnswerRecord[]> {
    await this.load();
    return cleanAskAnswers(this.list, this.now());
  }

  /**
   * Keeps one answer and writes the file a moment later.
   *
   * @param r - The answer (its time is set here).
   */
  async record(r: Omit<AskAnswerRecord, "at">): Promise<void> {
    await this.load();
    const rec: AskAnswerRecord = { ...r, at: this.now(), title: r.title.slice(0, ASK_ANSWER_TITLE_MAX) };
    this.list = cleanAskAnswers([rec, ...this.list], this.now());
    await this.write();
  }

  private load(): Promise<void> {
    this.loaded ??= readFile(this.file, "utf8").then(
      (t) => {
        this.list = cleanAskAnswers(JSON.parse(t), this.now());
      },
      () => undefined,
    ).catch(() => undefined);
    return this.loaded;
  }

  private write(): Promise<void> {
    const text = JSON.stringify(this.list);
    this.writes = this.writes.then(async () => {
      await mkdir(dirname(this.file), { recursive: true }).catch(() => undefined);
      const tmp = uniqueTmp(this.file);
      await writeFile(tmp, text, "utf8");
      await replaceFile(tmp, this.file);
    }).catch(() => undefined);
    return this.writes;
  }
}

/**
 * What a used button answered, in the log's words.
 *
 * @param a - The button's action.
 */
export function answerKindOf(a: AskAction): AskAnswerKind {
  if (a.route === "quick-approve") return a.decision === "allow" ? "approve" : "deny";
  if (a.route === "quick-run") return "run";
  if (a.route === "quick-cancel") return "not-now";
  if (a.route === "quick-stop") return "stop";
  return "answer";
}

/** Where and who a button press came from (the route reads it off the request). */
export interface AnswerSource {
  via: AskAnswerVia;
  device?: string;
}

/**
 * The log record of one press (without its time).
 *
 * @param a - The button's action.
 * @param meta - What the ask kept (title, risk).
 * @param from - Where the press came from.
 * @param ok - Whether it answered the ask (false: answered elsewhere a moment before).
 */
export function answerRecordOf(a: AskAction, meta: AskMeta | undefined, from: AnswerSource, ok: boolean): Omit<AskAnswerRecord, "at"> {
  return {
    kind: answerKindOf(a),
    via: from.via,
    ...(from.device ? { device: from.device.slice(0, 40) } : {}),
    risk: meta?.risk === "high" ? "high" : "normal",
    title: meta?.title ?? "",
    ok,
  };
}
