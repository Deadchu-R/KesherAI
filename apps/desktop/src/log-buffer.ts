import { appendFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";

/**
 * main.log's writer without blocking the app's window: lines are gathered and appended in the background a few times
 * a second (06.12, Windows "AppHang" on the PC: every request and every program started wrote a line with a
 * synchronous append on the thread that also runs the window; a slow disk then held the window up). On exit or a
 * crash, {@link LogBuffer.flushSync} writes what is left at once, so the last lines are never lost.
 */
export class LogBuffer {
  private lines: string[] = [];
  private timer?: NodeJS.Timeout;
  private writing?: Promise<void>;

  /**
   * @param file - The log file.
   * @param everyMs - How long lines wait before they are written.
   * @param maxLines - Past this many waiting lines they are written now (a burst never grows memory).
   */
  constructor(
    private readonly file: string,
    private readonly everyMs = 250,
    private readonly maxLines = 500,
  ) {}

  /**
   * Adds one full line (with its newline).
   *
   * @param line - The line.
   */
  push(line: string): void {
    this.lines.push(line);
    if (this.lines.length >= this.maxLines) void this.flush();
    else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), this.everyMs);
      this.timer.unref?.();
    }
  }

  /** Writes the waiting lines in the background (one append at a time, in order). */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const run = (this.writing ?? Promise.resolve()).then(async () => {
      if (!this.lines.length) return;
      const text = this.lines.join("");
      this.lines = [];
      await appendFile(this.file, text).catch(() => undefined);
    });
    this.writing = run;
    return run;
  }

  /** Writes the waiting lines now, synchronously (exit, crash). An append still running may land after them. */
  flushSync(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.lines.length) return;
    const text = this.lines.join("");
    this.lines = [];
    try {
      appendFileSync(this.file, text);
    } catch {
      // A log that cannot be written never stops the app.
    }
  }
}
