/**
 * The last answer of a slow read, given at once while a new one is read behind it (for screens: a list of models or
 * quotas that is a moment old is better than a page that waits a second for it).
 */
import { readFile } from "node:fs/promises";
import { writeJsonAtomic } from "./safe-json.js";

/**
 * Wraps a slow read for a screen.
 *
 * @param read - The slow read; its answer must survive JSON when `file` is given.
 * @param o - `file`: where the answer is kept, so the first ask after a start is quick too. `freshMs`: how young an
 *   answer may be for no new read to start. `now`: the clock (tests).
 * @returns A reader that answers with the kept value and reads again in the background; with nothing kept it waits for
 *   the read. A failed background read keeps the old value.
 */
export function lastValue<T>(read: () => Promise<T>, o: { file?: string; freshMs?: number; now?: () => number } = {}): () => Promise<T> {
  const now = o.now ?? Date.now;
  let kept: { value: T } | undefined;
  let readAt = -Infinity;
  let saved = "";
  let running: Promise<T> | undefined;
  let fromFile: Promise<void> | undefined;
  const refresh = (): Promise<T> =>
    (running ??= read()
      .then((value) => {
        kept = { value };
        readAt = now();
        const text = o.file ? JSON.stringify(value) : "";
        if (o.file && text !== saved) {
          saved = text;
          // Only a cache: a failed write costs a slow first answer after the next start.
          void writeJsonAtomic(o.file, value).catch(() => undefined);
        }
        return value;
      })
      .finally(() => {
        running = undefined;
      }));
  return async () => {
    if (!kept && o.file) {
      fromFile ??= readFile(o.file, "utf8").then(
        (t) => {
          kept ??= { value: JSON.parse(t) as T };
        },
        () => undefined,
      ).catch(() => undefined);
      await fromFile;
    }
    if (!kept) return refresh();
    if (now() - readAt >= (o.freshMs ?? 0)) void refresh().catch(() => undefined);
    return kept.value;
  };
}
