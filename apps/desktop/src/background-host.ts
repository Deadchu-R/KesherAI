/**
 * The browser's background window (Roee, 29.11 22:52): the phone's remote browser and the model's browser tools work
 * without anyone opening KesherAI's browser pane on the PC, also when the app window is minimized, hidden in the tray
 * or was never made (`--headless`). The pane's tabs (browser-pane.ts) are painted in this window while they are not
 * on the computer's screen. It is never focused, not in the taskbar or Alt+Tab, and never on any screen.
 *
 * Two ways to keep a hidden page painting (Electron paints only pages in a window it considers visible):
 * - `offscreen`: shown without focus, placed far outside every screen (tested in Electron 33: pages there paint);
 * - `hidden`: never shown; the tab keeps painting because its background throttling is off while the phone looks.
 * The host starts with `offscreen` and switches to the other way when the pictures stay empty (`noPicture`), and logs
 * which way worked, so the main log tells which one a computer needs.
 *
 * Idle cleanup: the window closes after {@link IDLE_MS} with no phone looking and no use by the model.
 * This file has no Electron imports: the window comes from a factory (tests use fakes).
 */

/** How long the window stays without a phone looking and without the model's use. */
export const IDLE_MS = 10 * 60_000;

/** How often the idle check runs. */
export const SWEEP_MS = 60_000;

/** Empty pictures in a row (each after a repaint request) before the other painting way is tried. */
export const EMPTY_LIMIT = 6;

/** How the background window keeps its pages painted (see the top of this file). */
export type HostMode = "offscreen" | "hidden";

/** The size the window is made at. */
export interface HostSize {
  width: number;
  height: number;
}

/** What the host needs from a window (browser-pane.ts makes an Electron `BaseWindow`). */
export interface HostWindow {
  isDestroyed(): boolean;
  destroy(): void;
  /** Resizes the window (it stays off every screen). */
  resize(size: HostSize): void;
}

/** Makes the background window. */
export type HostFactory<W extends HostWindow> = (size: HostSize, mode: HostMode) => W;

/** Options for {@link BackgroundHost}. */
export interface BackgroundHostOptions<W extends HostWindow> {
  /** Makes the window. */
  create: HostFactory<W>;
  /** Called after the window closed for being idle (the pane frees what only it used). */
  closed?: () => void;
  /** Whether a phone looks at a tab now (no idle close while it does). */
  viewing?: () => boolean;
  /** Lines for the main log (`[remote-browser]`). */
  log?: (line: string) => void;
  /** The clock (tests). */
  now?: () => number;
  /** Idle time before closing (tests). */
  idleMs?: number;
}

/**
 * The background window's lifecycle: made when first needed, resized to the page size, closed when idle, and the
 * painting way switched when pictures stay empty.
 */
export class BackgroundHost<W extends HostWindow> {
  private win: W | undefined;
  private size: HostSize = { width: 0, height: 0 };
  private lastUse = 0;
  private empties = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** The painting way: kept for the app's run once a way gave a picture. */
  mode: HostMode = "offscreen";
  private proven = false;

  constructor(private opts: BackgroundHostOptions<W>) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /** @returns The window when it is open, else undefined (nothing is made). */
  get current(): W | undefined {
    return this.win && !this.win.isDestroyed() ? this.win : undefined;
  }

  /**
   * The window, made when missing and resized when the page size changed. Counts as use.
   *
   * @param size - The page size in CSS pixels.
   * @param why - For the log: who needs it (`phone`, `model`).
   * @returns The window.
   */
  get(size: HostSize, why = "phone"): W {
    this.use();
    const open = this.current;
    if (open) {
      if (open && (size.width !== this.size.width || size.height !== this.size.height)) open.resize(size);
      this.size = { ...size };
      return open;
    }
    this.size = { ...size };
    this.win = this.opts.create(size, this.mode);
    this.opts.log?.(`background window created (${size.width}x${size.height}, ${this.mode}, for the ${why})`);
    this.startSweep();
    return this.win;
  }

  /** Marks use now (a phone frame, a model's browser step): the idle clock starts again. */
  use(): void {
    this.lastUse = this.now();
  }

  /**
   * A picture came back (the page paints): the painting way is kept.
   */
  gotPicture(): void {
    this.empties = 0;
    if (!this.proven) this.opts.log?.(`background window paints (${this.mode})`);
    this.proven = true;
  }

  /**
   * A picture came back empty even after a repaint request. After {@link EMPTY_LIMIT} in a row, while no way has
   * worked yet, the window is closed and made again the other way.
   *
   * @returns True when the way changed (the caller re-adds its tab to the new window).
   */
  noPicture(): boolean {
    if (this.proven || !this.current) return false;
    this.empties++;
    if (this.empties < EMPTY_LIMIT) return false;
    this.empties = 0;
    const next: HostMode = this.mode === "offscreen" ? "hidden" : "offscreen";
    this.opts.log?.(`background window: no picture in ${this.mode} mode, trying ${next}`);
    this.mode = next;
    this.closeWindow();
    return true;
  }

  /**
   * The idle check: closes the window when no phone looks and nothing used it for the idle time.
   *
   * @returns True when it closed the window.
   */
  sweep(): boolean {
    if (!this.current) return false;
    if (this.opts.viewing?.()) return false;
    const idle = this.now() - this.lastUse;
    if (idle < (this.opts.idleMs ?? IDLE_MS)) return false;
    this.opts.log?.(`background window closed (idle ${Math.round(idle / 60_000)} min, no phone and no model use)`);
    this.closeWindow();
    this.opts.closed?.();
    return true;
  }

  private startSweep(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  private closeWindow(): void {
    const w = this.win;
    this.win = undefined;
    if (w && !w.isDestroyed()) w.destroy();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Closes the window and stops the idle check (the app quits). */
  dispose(): void {
    this.closeWindow();
  }
}
