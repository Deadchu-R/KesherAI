/**
 * The dispatcher's run-results store (WORK_LIST "Task dispatcher on the CPU", D1): one JSONL line per ended inbox run
 * (who ran it, on which model, the task's class, risk, whether it succeeded, minutes, tokens/cost when known, and a
 * short cleaned failure reason), in KesherAI's data folder. Append-only; capped at {@link RUNS_CAP} rows: once the file
 * holds a quarter more, it is rewritten with the newest {@link RUNS_CAP} (write then rename), so a write stays one append.
 *
 * The summary per (executor, model, class) is {@link summarizeRuns} (packages/shared), which the scorer reads.
 */
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DISPATCH_RUN_ENDS, redactLeaks, summarizeRuns, taskClassOf, type DispatchRunRow, type DispatchRunStatus, type DispatchStat, type InboxTaskView } from "@kesher/shared";
import { redactReport } from "./inbox-policy.js";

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
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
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
  };
}

/** A row read back, checked (a damaged line is skipped). */
function parseRow(line: string): DispatchRunRow | undefined {
  try {
    const r = JSON.parse(line) as DispatchRunRow;
    return r && typeof r.at === "number" && typeof r.executor === "string" && typeof r.cls === "string" && typeof r.ok === "boolean" ? r : undefined;
  } catch {
    return undefined;
  }
}

/** The store: one JSONL file, appended one row at a time, one write at a time. */
export class DispatchRuns {
  private writing: Promise<void> = Promise.resolve();
  /** Rows in the file, once known (counted on the first write). */
  private count: number | undefined;

  /**
   * @param file - The JSONL file (in KesherAI's data folder).
   * @param cap - The most rows kept (default {@link RUNS_CAP}).
   */
  constructor(private readonly file: string, private readonly cap = RUNS_CAP) {}

  /**
   * Adds one row; when the file holds a quarter more than the cap, keeps only the newest `cap` rows.
   *
   * @param row - The row.
   */
  append(row: DispatchRunRow): Promise<void> {
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      if (this.count === undefined) this.count = (await this.rows()).length;
      await appendFile(this.file, `${JSON.stringify(row)}\n`);
      this.count++;
      if (this.count > this.cap * 1.25) {
        const keep = (await this.rows()).slice(-this.cap);
        const tmp = `${this.file}.${process.pid}.tmp`;
        await writeFile(tmp, keep.map((r) => JSON.stringify(r)).join("\n") + "\n");
        await rename(tmp, this.file);
        this.count = keep.length;
      }
    }).catch(() => undefined);
    return this.writing;
  }

  /** Every row kept, oldest first (none when there is no file yet). */
  async rows(): Promise<DispatchRunRow[]> {
    const text = await readFile(this.file, "utf8").catch(() => "");
    const out: DispatchRunRow[] = [];
    for (const line of text.split("\n")) {
      const r = line.trim() ? parseRow(line) : undefined;
      if (r) out.push(r);
    }
    return out.slice(-this.cap);
  }

  /** The summary per (executor, model, class), after pending writes. */
  async summary(): Promise<DispatchStat[]> {
    await this.writing;
    return summarizeRuns(await this.rows());
  }
}
