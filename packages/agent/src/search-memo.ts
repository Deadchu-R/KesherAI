/**
 * Remembers a session's searches, beside read-memo.ts (which does the same for read_file). Task-inbox runs on GhostCLI
 * lost whole runs to searching: 29 tasks between 20 and 24.12 ended at their request budget, the last one (r-20261224-35)
 * after going back and forth between the same two files.
 */

/** From this many searches with no changed file, a task run is told to start its edit, and again every few searches. */
export const SEARCH_NUDGE_AT = 12;
/** Between two such nudges. */
const SEARCH_NUDGE_EVERY = 6;

/** The searches of one session since its last change to the project. */
export class SearchMemo {
  private seen = new Map<string, { callId: string }>();
  private count = 0;

  /** The key of a search: its arguments, in a fixed order. */
  static key(input: Record<string, unknown>): string {
    return JSON.stringify([input.pattern ?? "", input.glob ?? "", input.path ?? ""]);
  }

  /** Something may have changed the project (a write or a command), or the user wrote: every search is new again. */
  reset(): void {
    this.seen.clear();
    this.count = 0;
  }

  /**
   * The note for the same search asked again while nothing changed and its result is still in what the model reads, or
   * undefined when the search should run.
   *
   * @param key - From {@link SearchMemo.key}.
   * @param shown - Whether an earlier result is still sent in full.
   */
  repeat(key: string, shown: (callId: string) => boolean): string | undefined {
    const was = this.seen.get(key);
    if (!was || !shown(was.callId)) return undefined;
    return `[KesherAI] Not searched again: you already ran exactly this search (result id "${was.callId}") and nothing in the project changed since. Its result is above. Search for something else, read the lines it found, or make the change now.`;
  }

  /**
   * Records a search that ran.
   *
   * @param key - From {@link SearchMemo.key}.
   * @param callId - The tool call's id.
   * @returns The nudge to put after the result of a task run, or undefined.
   */
  record(key: string, callId: string): string | undefined {
    this.seen.set(key, { callId });
    this.count++;
    const past = this.count - SEARCH_NUDGE_AT;
    if (past < 0 || past % SEARCH_NUDGE_EVERY) return undefined;
    return `[KesherAI] ${this.count} searches so far and no file changed. The run has a limited number of steps. Write down what you know, make the smallest working change now, and search again only for what that change needs. If something blocks you, end with a report that says what.`;
  }
}
