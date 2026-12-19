/**
 * New task-inbox ids (`r-YYYYMMDD-NN`): unique and rising within a day.
 *
 * 03.12: the old way took the first free number among the tasks still in the list, so after a task left the list
 * (removed, capped, dropped research) its number was handed out again and the new task overwrote the old one's files
 * (`tasks/<id>.md`, `results/<id>.md`) on the inbox branch. Now a per-day counter is kept with the inbox's state and is
 * never lowered: the next number is above the counter and above every id this PC still knows (open, closed, the
 * closed-ids ledger, and the ids last listed on the branch).
 *
 * 19.12: the counter is also kept in its own small file next to the inbox's state ({@link seqFileFor}), written at once
 * (synchronously, write then rename) each time an id is handed out. A lost or rewritten state file, an app restart or
 * a clean-up of done tasks no longer lowers it, and two ids made at the same moment never read the same counter.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The per-day counter saved with the inbox: the UTC day (`YYYYMMDD`) and the last number handed out that day. */
export interface IdSeq {
  day: string;
  n: number;
}

/**
 * The UTC day of a time, as task ids carry it.
 *
 * @param ms - Milliseconds since the epoch.
 * @returns `YYYYMMDD`.
 */
export function idDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * The highest number used on a day among some ids (any one-letter prefix: `r-`, `o-`, …).
 *
 * @param day - `YYYYMMDD`.
 * @param ids - Known task ids; ids of other days or other shapes are ignored.
 * @returns The highest number, or 0 when none is from that day.
 */
export function maxIdOfDay(day: string, ids: Iterable<string>): number {
  let max = 0;
  const re = new RegExp(`^[a-z]-${day}-(\\d+)$`);
  for (const id of ids) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * The counter raised to cover the given ids (so ids seen on the branch or in the ledger are never handed out again).
 *
 * @param seq - The saved counter, if any.
 * @param day - Today (`YYYYMMDD`).
 * @param ids - Known ids.
 * @returns The new counter for `day`; it is never lower than the saved one on the same day.
 */
export function raiseSeq(seq: IdSeq | undefined, day: string, ids: Iterable<string>): IdSeq {
  const base = seq?.day === day ? seq.n : 0;
  return { day, n: Math.max(base, maxIdOfDay(day, ids)) };
}

/**
 * The next new task id and the counter to save with it.
 *
 * @param seq - The saved counter, if any.
 * @param ms - The time now (ms since the epoch); its UTC day goes in the id.
 * @param known - Every id this PC knows (list, ledger, branch listing).
 * @returns The id (`r-YYYYMMDD-NN`, two digits at least) and the counter after it.
 */
export function nextTaskId(seq: IdSeq | undefined, ms: number, known: Iterable<string>): { id: string; seq: IdSeq } {
  const day = idDay(ms);
  const n = raiseSeq(seq, day, known).n + 1;
  return { id: `r-${day}-${String(n).padStart(2, "0")}`, seq: { day, n } };
}

/**
 * The counter file that goes with an inbox state file: `inbox-id-seq.json` in the same folder.
 *
 * @param stateFile - The inbox's state file.
 * @returns The counter file's path.
 */
export function seqFileFor(stateFile: string): string {
  return join(dirname(stateFile), "inbox-id-seq.json");
}

/**
 * Reads the saved counter file.
 *
 * @param file - The counter file ({@link seqFileFor}).
 * @returns The counter, or undefined when the file is missing or not a counter.
 */
export function readSeqFile(file: string): IdSeq | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<IdSeq>;
    return typeof v.day === "string" && /^\d{8}$/.test(v.day) && Number.isInteger(v.n) && (v.n as number) >= 0 ? { day: v.day, n: v.n as number } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes the counter file at once (write then rename), so it is on disk before the id it covers is used.
 *
 * @param file - The counter file ({@link seqFileFor}).
 * @param seq - The counter to keep.
 */
export function writeSeqFile(file: string, seq: IdSeq): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(seq));
  renameSync(tmp, file);
}

/**
 * The higher of two counters for the same day (a counter of another day counts as 0).
 *
 * @param a - One counter (the state's).
 * @param b - The other (the counter file's).
 * @param day - Today (`YYYYMMDD`).
 * @returns The counter to go on from, or undefined when neither is from `day`.
 */
export function higherSeq(a: IdSeq | undefined, b: IdSeq | undefined, day: string): IdSeq | undefined {
  const n = Math.max(a?.day === day ? a.n : 0, b?.day === day ? b.n : 0);
  return n ? { day, n } : undefined;
}
