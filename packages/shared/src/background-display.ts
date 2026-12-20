/**
 * Hidden background-display execution (Android 14+): the rules the phone app and the computer share.
 *
 * A background task runs in a virtual display driven by an AccessibilityService, so it never takes typing focus from
 * the main screen. Tasks for the same app wait in a queue (one at a time per app). When the display shows a secure
 * screen (a password field or a window with FLAG_SECURE) the task pauses by itself and hands over to the person.
 */

/** Where a background task is. */
export type BackgroundTaskState = "queued" | "running" | "paused-secure" | "done" | "failed";

/** One task for the hidden display. */
export interface BackgroundTask {
  id: string;
  /** Android package name of the app the task operates. */
  appPackage: string;
  goal: string;
  state: BackgroundTaskState;
  /** Why the task is paused, when `state` is `paused-secure`. */
  pauseReason?: "password" | "flag-secure";
}

/** What the accessibility service reports about the screen the hidden display shows now. */
export interface DisplaySnapshot {
  /** True when the window sets FLAG_SECURE (the frame cannot be captured). */
  flagSecure: boolean;
  /** True when a focused node is a password field. */
  passwordField: boolean;
  /** The lowest Android API level needed is 34 (Android 14). */
  apiLevel: number;
  /** A short text line for the preview card (current app label or last action). */
  caption?: string;
}

/** The live preview card the phone shows for a running background task. */
export interface PreviewCard {
  taskId: string;
  appPackage: string;
  title: string;
  /** Hidden when the screen is secure: no frame is shown, only the handover prompt. */
  showFrame: boolean;
  needsHandover: boolean;
}

/** The lowest Android API level that supports the hidden display path (Android 14). */
export const BACKGROUND_DISPLAY_MIN_API = 34;

/**
 * Whether this phone can run tasks on the hidden display.
 *
 * @param apiLevel - The phone's Android API level.
 * @returns True from Android 14 up.
 */
export function supportsBackgroundDisplay(apiLevel: number): boolean {
  return Number.isFinite(apiLevel) && apiLevel >= BACKGROUND_DISPLAY_MIN_API;
}

/**
 * Decides whether the screen needs the person (password or FLAG_SECURE).
 *
 * @param snap - The latest screen report.
 * @returns The pause reason, or undefined when the task may continue.
 */
export function secureReason(snap: DisplaySnapshot): "password" | "flag-secure" | undefined {
  if (snap.passwordField) return "password";
  if (snap.flagSecure) return "flag-secure";
  return undefined;
}

/** A queue of background tasks: one running task per app, the rest wait in order. */
export class BackgroundQueue {
  private readonly tasks: BackgroundTask[] = [];

  /**
   * Adds a task. It starts at once unless the same app already has a running or paused task.
   *
   * @param id - A unique task id.
   * @param appPackage - The app's package name.
   * @param goal - What the task should do.
   * @returns The new task.
   */
  add(id: string, appPackage: string, goal: string): BackgroundTask {
    const busy = this.tasks.some(
      (t) => t.appPackage === appPackage && (t.state === "running" || t.state === "paused-secure")
    );
    const task: BackgroundTask = { id, appPackage, goal, state: busy ? "queued" : "running" };
    this.tasks.push(task);
    return task;
  }

  /** All tasks, in the order they were added. */
  list(): readonly BackgroundTask[] {
    return this.tasks;
  }

  /**
   * Feeds a screen report to a task: pauses it on a secure screen, resumes it when the screen is safe again.
   *
   * @param id - The task id.
   * @param snap - The latest screen report.
   * @returns The task after the update, or undefined for an unknown id.
   */
  report(id: string, snap: DisplaySnapshot): BackgroundTask | undefined {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return undefined;
    const reason = secureReason(snap);
    if (task.state === "running" && reason) {
      task.state = "paused-secure";
      task.pauseReason = reason;
    } else if (task.state === "paused-secure" && !reason) {
      task.state = "running";
      delete task.pauseReason;
    }
    return task;
  }

  /**
   * Ends a task and starts the next queued task of the same app.
   *
   * @param id - The task id.
   * @param ok - True when it finished, false when it failed.
   * @returns The task that started next, if any.
   */
  finish(id: string, ok: boolean): BackgroundTask | undefined {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return undefined;
    task.state = ok ? "done" : "failed";
    delete task.pauseReason;
    const next = this.tasks.find((t) => t.appPackage === task.appPackage && t.state === "queued");
    if (next) next.state = "running";
    return next;
  }
}

/**
 * Builds the live preview card for a task.
 *
 * @param task - The task.
 * @param snap - The latest screen report.
 * @returns The card; the frame is hidden on a secure screen.
 */
export function previewCard(task: BackgroundTask, snap: DisplaySnapshot): PreviewCard {
  const secure = secureReason(snap) !== undefined;
  return {
    taskId: task.id,
    appPackage: task.appPackage,
    title: snap.caption ?? task.goal,
    showFrame: !secure && task.state === "running",
    needsHandover: task.state === "paused-secure",
  };
}
