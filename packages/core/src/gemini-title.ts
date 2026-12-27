/**
 * A Gemini notification's title, told by the owner's phone (sealed, through the hub), starts one read of the research
 * chats now. Only the title arrives (never the notification text); it is not logged or kept; with the setting off
 * nothing happens. The reader's own timed run stays as the backup.
 */

/** Notifications closer together than this start one read. */
export const TITLE_WINDOW_MS = 60_000;

/** What the trigger needs. */
export interface TitleTriggerDeps {
  /** The reader's `phoneTitle` setting. */
  enabled(): boolean | Promise<boolean>;
  /** Starts a read (the reader's `runNow`). */
  run(): Promise<unknown>;
  now?(): number;
}

/**
 * Makes the handler for one title from the phone.
 *
 * @param d - The setting, the reader and the clock.
 * @returns A function that resolves to whether it started a read.
 */
export function geminiTitleTrigger(d: TitleTriggerDeps): (title: string) => Promise<boolean> {
  const now = d.now ?? Date.now;
  let last = -Infinity;
  return async (title) => {
    if (typeof title !== "string" || !title.trim() || !(await d.enabled())) return false;
    const t = now();
    if (t - last < TITLE_WINDOW_MS) return false;
    last = t;
    void d.run().catch(() => undefined);
    return true;
  };
}
