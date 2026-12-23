/**
 * The dispatcher's run-results store (WORK_LIST "Task dispatcher on the CPU", D1): one JSONL line per ended inbox run
 * (who ran it, on which model, the task's class, risk, whether it succeeded, minutes, tokens/cost when known, and a
 * short cleaned failure reason), in KesherAI's data folder. Append-only; capped at {@link RUNS_CAP} rows: once the file
 * holds a quarter more, it is rewritten with the newest {@link RUNS_CAP} (write then rename), so a write stays one append.
 *
 * The summary per (executor, model, class) is {@link summarizeRuns} (packages/shared), which the scorer reads.
 * The dispatcher's decision log (D6, {@link DispatchLog}) is the same kind of capped file.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DISPATCH_RUN_ENDS, redactLeaks, summarizeRuns, taskClassOf, type DispatchLogRow, type DispatchRunRow, type DispatchRunStatus, type DispatchStat, type InboxTaskView } from "@kesher/shared";
import { redactReport } from "./inbox-policy.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/** The most rows kept. */
export const RUNS_CAP = 2000;

/** The longest failure reason kept. */
const WHY_MAX = 160;

/**
 * A failure reason as the store keeps it: one line, at most {@link WHY_MAX} characters, with keys, tokens, emails and
 * every absolute path (home folders, drives, system folders) hidden. Repo-relative paths stay.
 *
 * @param note - The task's note.
 * @param me - This computer's user name and home folder (hidden too).
 * @returns The reason, or undefined when there is none.
 */
export function cleanFailReason(note: string | undefined, me: { username?: string; home?: string } = {}): string | undefined {
  if (!note?.trim()) return undefined;
  let text = redactLeaks(note).text;
  text = redactReport(text, me).text;
  text = text
    .replace(/[\w.+-]{1,254}@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b[a-z]:[\\/][^\s"'`<>]*/gi, "<path>")
    .replace(/(^|[\s("'`=])~?(?:\/(?:home|Users|mnt|tmp|var|etc|opt|root|private|usr|srv|Volumes)\b|~[\\/])[^\s"'`<>]*/g, "$1<path>")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > WHY_MAX ? `${text.slice(0, WHY_MAX - 1)}…` : text;
}

/**
 * The row for a task whose run just ended, or undefined when its status is not a run's end or it never started.
 *
 * @param t - The task.
 * @param now - The time (ms), used when the task has no end time.
 * @param me - As for {@link cleanFailReason}.
 * @returns The row.
 */
export function runRowOf(t: InboxTaskView, now: number, me: { username?: string; home?: string } = {}): DispatchRunRow | undefined {
  if (!DISPATCH_RUN_ENDS.includes(t.status as DispatchRunStatus) || t.startedAt === undefined) return undefined;
  const at = t.endedAt ?? now;
  const ok = t.status === "done";
  const why = ok ? undefined : cleanFailReason(t.note, me);
  return {
    at,
    id: t.id,
    executor: t.runBy,
    model: (t.modelUsed ?? t.model ?? "").slice(0, 80),
    kind: t.kind ?? "code",
    cls: taskClassOf(t),
    risk: t.risk,
    ...(t.size ? { size: t.size } : {}),
    ok,
    status: t.status as DispatchRunStatus,
    minutes: Math.max(0, Math.round((at - t.startedAt) / 6_000) / 10),
    ...(why ? { why } : {}),
    ...(!ok && t.failure ? { side: t.failure.side, code: t.failure.code } : {}),
  };
}

/** A run row read back, checked (a damaged line is skipped). */
function parseRow(line: string): DispatchRunRow | undefined {
  try {
    const r = JSON.parse(line) as DispatchRunRow;
    return r && typeof r.at === "number" && typeof r.executor === "string" && typeof r.cls === "string" && typeof r.ok === "boolean" ? r : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A capped JSONL file: appended one row at a time, one write at a time. Once the file holds a quarter more rows than
 * the cap it is rewritten with the newest `cap` (write then rename), so a write stays one append; reads never return
 * more than `cap` rows.
 */
export class CappedJsonl<T> {
  private writing: Promise<void> = Promise.resolve();
  /**
   * The newest `cap` rows, oldest first: read from the file once, then kept in step with every append, so reads (the
   * Tasks page polls) never touch the file. KesherAI's data folder has one writer, this process.
   */
  private cache: T[] | undefined;

  /**
   * @param file - The JSONL file (in KesherAI's data folder).
   * @param cap - The most rows kept.
   * @param parse - Reads one line back, or undefined for a damaged one.
   */
  constructor(private readonly file: string, private readonly cap: number, private readonly parse: (line: string) => T | undefined) {}

  /**
   * Adds one row; when the file holds a quarter more than the cap, keeps only the newest `cap` rows.
   *
   * @param row - The row.
   */
  append(row: T): Promise<void> {
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const rows = await this.load();
      await appendFile(this.file, `${JSON.stringify(row)}\n`);
      rows.push(row);
      if (rows.length > this.cap * 1.25) {
        const keep = rows.slice(-this.cap);
        const tmp = uniqueTmp(this.file);
        await writeFile(tmp, keep.map((r) => JSON.stringify(r)).join("\n") + "\n");
        await replaceFile(tmp, this.file);
        this.cache = keep;
      }
    }).catch(() => undefined);
    return this.writing;
  }

  /** Every row kept (at most `cap`), oldest first, after pending writes (none when there is no file yet). */
  async rows(): Promise<T[]> {
    await this.writing;
    return (await this.load()).slice(-this.cap);
  }

  /** The rows in memory: read from the file on first use. */
  private async load(): Promise<T[]> {
    return (this.cache ??= await this.read());
  }

  /** The file's rows, at most `cap`, oldest first. */
  private async read(): Promise<T[]> {
    const text = await readFile(this.file, "utf8").catch(() => "");
    const out: T[] = [];
    for (const line of text.split("\n")) {
      const r = line.trim() ? this.parse(line) : undefined;
      if (r) out.push(r);
    }
    return out.slice(-this.cap);
  }
}

/** The run-results store: one row per ended run, newest {@link RUNS_CAP} kept. */
export class DispatchRuns extends CappedJsonl<DispatchRunRow> {
  /**
   * @param file - The JSONL file (in KesherAI's data folder).
   * @param cap - The most rows kept (default {@link RUNS_CAP}).
   */
  constructor(file: string, cap = RUNS_CAP) {
    super(file, cap, parseRow);
  }

  /** The summary per (executor, model, class), after pending writes. */
  async summary(): Promise<DispatchStat[]> {
    return summarizeRuns(await this.rows());
  }
}

/** The most decision-log rows kept (D6). */
export const LOG_CAP = 1000;

/** A decision-log row read back, checked. */
function parseLogRow(line: string): DispatchLogRow | undefined {
  try {
    const r = JSON.parse(line) as DispatchLogRow;
    return r && typeof r.at === "number" && typeof r.id === "string" && typeof r.executor === "string" && (r.what === "assign" || r.what === "order") ? r : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The dispatcher's decision log (D6): one row per "auto" assignment and per pick out of today's order (time, task id,
 * executor, score, reason, the executors a hard rule left out). No task text. Newest {@link LOG_CAP} kept.
 */
export class DispatchLog extends CappedJsonl<DispatchLogRow> {
  /**
   * @param file - The JSONL file (in KesherAI's data folder).
   * @param cap - The most rows kept (default {@link LOG_CAP}).
   */
  constructor(file: string, cap = LOG_CAP) {
    super(file, cap, parseLogRow);
  }

  /**
   * The newest rows, newest first.
   *
   * @param limit - How many (1 to the cap; default 100).
   */
  async newest(limit = 100): Promise<DispatchLogRow[]> {
    const n = Math.min(LOG_CAP, Math.max(1, Math.floor(Number.isFinite(limit) ? limit : 100)));
    return (await this.rows()).slice(-n).reverse();
  }
}
