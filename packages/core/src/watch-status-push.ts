/**
 * The watch's status line (shared/watch-status.ts) on its way to the Wear OS app: the computer works it out from what it
 * already knows (tasks running, approvals waiting, the weekly schedule) and tells the phone app, which passes it to the
 * watch over the Data Layer (`/kesher/status`, apps/android/wear/CONTRACT.md) for the Tile and the complication.
 *
 * Nothing polls the phone: a status goes out only when it differs from the last one that reached a phone, after a note
 * (a task started or ended, an ask came or went) and once a minute for the schedule's edges. A status is silent (no
 * notification), so quiet hours do not hold it back; it carries only counts and a clock time.
 */
import { WATCH_STATUS_MAX_AGE_MS, watchStatusMessage, watchStatusOf, type WatchStatus, type WatchStatusMessage } from "@kesher/shared";

/** What the pusher reads and calls. */
export interface WatchStatusDeps {
  /** Tasks running now. */
  tasks: () => Promise<number> | number;
  /** Approvals waiting. */
  approvals: () => number;
  /** `taskInbox.autonomousHours`. */
  autonomousHours: () => unknown;
  /** `notifications.quietHours`. */
  quietHours: () => unknown;
  /** A Bluetooth audio headset is connected to the phone right now; undefined = unknown (watch treats as no headset). */
  bluetoothHeadset?: () => boolean | undefined;
  /** The user's chosen default for watch TTS; undefined = `headset` (mute-by-default safety). */
  ttsDefault?: () => "mute" | "headset" | "always" | undefined;
  /** Hands the status to the phone app; true when a phone got it. */
  send: (s: WatchStatusMessage) => Promise<boolean>;
  /** The clock (ms); tests move it. */
  now?: () => number;
}

/** Works out the watch's status and sends it when it changed. */
export class WatchStatusPush {
  private last = "";
  private lastAt = 0;
  private poking?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;
  /** A pass is running: a second one (a poke and the minute timer together) would send the same status twice. */
  private refreshing = false;

  /** @param deps - What to read and where to send. */
  constructor(private readonly deps: WatchStatusDeps) {}

  /** @returns The status now. */
  async status(): Promise<WatchStatus> {
    const now = this.deps.now?.() ?? Date.now();
    const tasks = await Promise.resolve(this.deps.tasks()).catch(() => 0);
    const bluetoothHeadset = this.deps.bluetoothHeadset?.();
    const ttsDefault = this.deps.ttsDefault?.();
    return watchStatusOf({
      tasks,
      approvals: this.deps.approvals(),
      autonomousHours: this.deps.autonomousHours(),
      quietHours: this.deps.quietHours(),
      now,
      ...(bluetoothHeadset !== undefined ? { bluetoothHeadset } : {}),
      ...(ttsDefault !== undefined ? { ttsDefault } : {}),
    });
  }

  /** @returns The status as the watch gets it (also what GET /api/watch/status answers). */
  async message(): Promise<WatchStatusMessage> {
    return watchStatusMessage(await this.status(), this.deps.now?.() ?? Date.now());
  }

  /**
   * Sends the status when it is not the one the phone already has, or when that one is half as old as the watch trusts it.
   *
   * @returns Whether a status went out.
   */
  async refresh(): Promise<boolean> {
    if (this.refreshing) return false;
    this.refreshing = true;
    try {
      return await this.refreshOnce();
    } finally {
      this.refreshing = false;
    }
  }

  /** One pass of {@link refresh}: the status is worked out once (the tasks list is read once, not twice). */
  private async refreshOnce(): Promise<boolean> {
    const status = await this.status();
    const now = this.deps.now?.() ?? Date.now();
    const m = watchStatusMessage(status, now);
    // The key leaves out the words and the time limit: only a changed count or schedule edge is worth a message.
    const key = JSON.stringify(status);
    if (key === this.last && now - this.lastAt < WATCH_STATUS_MAX_AGE_MS / 2) return false;
    const sent = await this.deps.send(m).catch(() => false);
    // A status no phone got is tried again at the next refresh.
    if (sent) {
      this.last = key;
      this.lastAt = now;
    }
    return sent;
  }

  /** A note went by (a task, an ask): refresh soon, once for a burst of them. */
  poke(): void {
    if (this.poking) return;
    this.poking = setTimeout(() => {
      this.poking = undefined;
      void this.refresh().catch(() => undefined);
    }, 2000);
    this.poking.unref?.();
  }

  /** Starts the once-a-minute check for the schedule's edges. */
  start(): void {
    this.timer ??= setInterval(() => void this.refresh().catch(() => undefined), 60_000);
    this.timer.unref?.();
  }

  /** Stops the timers. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.poking) clearTimeout(this.poking);
    this.timer = this.poking = undefined;
  }
}
