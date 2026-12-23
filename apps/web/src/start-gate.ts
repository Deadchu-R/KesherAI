/**
 * Holds back the reads the first screen does not show (banners, badges, background lists) until it has been drawn.
 * The page asked about forty things at once while it was still building itself, and on a phone the answers competed
 * with the first screen. Nothing is dropped: the held reads start a moment later a few at a time, or all at once on a
 * touch, a key or a move to another page.
 */

/** What the start screen and the welcome card show: these are never held. */
export const FIRST_SCREEN = /^\/api\/(onboarding|health|version|appearance|settings|user|models|parts|pins|projects|conversations)(\?|$)/;

/** How long after the app is first on screen the held reads start (ms). */
export const AFTER_FIRST_SCREEN_MS = 600;

/** The longest the hold lasts, should the first screen never report itself (ms). */
export const HOLD_LIMIT_MS = 4_000;

/** The held reads start this many at a time, so their answers do not land in one long step. */
export const BATCH = 4;

/** The wait between those batches (ms). */
export const BATCH_GAP_MS = 60;

/** The reads waiting, in the order they were asked; undefined when nothing is held. */
let waiting: Array<() => void> | undefined;
let open: (atOnce: boolean) => void = () => undefined;

/**
 * Starts holding (main.tsx, only when the page opens on the start screen).
 *
 * @param limit - The longest the hold lasts (ms).
 */
export function holdStartReads(limit: number = HOLD_LIMIT_MS): void {
  const events = ["pointerdown", "keydown", "hashchange"];
  const queue: Array<() => void> = [];
  const now = () => open(true);
  let draining = false;
  const send = (count: number) => {
    for (const go of queue.splice(0, count)) go();
    if (queue.length) return void setTimeout(send, BATCH_GAP_MS, BATCH);
    end();
  };
  const end = () => {
    if (waiting === queue) waiting = undefined;
    clearTimeout(timer);
    if (typeof removeEventListener === "function") for (const e of events) removeEventListener(e, now);
  };
  open = (atOnce) => {
    if (atOnce) return send(queue.length);
    if (!draining) {
      draining = true;
      send(BATCH);
    }
  };
  const timer = setTimeout(() => open(false), limit);
  if (typeof addEventListener === "function") for (const e of events) addEventListener(e, now);
  waiting = queue;
}

/**
 * The first screen is up: the held reads start shortly.
 *
 * @param delay - The wait before they do (ms).
 */
export function firstScreenShown(delay: number = AFTER_FIRST_SCREEN_MS): void {
  if (waiting) setTimeout(() => open(false), delay);
}

/** Resolves when work that the first screen does not need may start (at once when nothing is held). */
export function afterFirstScreen(): Promise<void> {
  const queue = waiting;
  return queue ? new Promise((done) => queue.push(done)) : Promise.resolve();
}

/**
 * What a read waits for before it is sent.
 *
 * @param path - The request path.
 * @returns Undefined when it goes now; otherwise a promise that resolves when it may.
 */
export function startHold(path: string): Promise<void> | undefined {
  return waiting && !FIRST_SCREEN.test(path) ? afterFirstScreen() : undefined;
}
