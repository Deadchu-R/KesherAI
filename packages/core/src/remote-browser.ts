/**
 * "Open the PC's browser" (Roee, 29.11): the owner drives KesherAI's own browser pane from their paired phone, live,
 * for example to sign in to a Google account there without being at the computer.
 *
 * - One session at a time, for one tab of the pane, started explicitly from the phone (the route in
 *   routes/remote-browser.ts checks that the caller is the owner's paired phone).
 * - No debugger on the user's tab (Roee 29.11 19:41: Google's sign-in refused a tab with DevTools attached). Frames
 *   are the app's own captures (`webContents.capturePage`, JPEG scaled to the phone's width), at most {@link MAX_FPS}
 *   a second, only while the phone's view is visible and the connection is free, and only when the picture changed.
 *   Input is the app's own `sendInputEvent` / `insertText`. CDP stays for the model's own (agent) tabs.
 * - Input: taps and scrolls (phone pixels mapped to the page's CSS pixels), text (Hebrew and any IME work; this is the
 *   human typing, so password fields ARE allowed here, unlike the model's tools), keys, back / forward / reload and the
 *   address bar. Tabs (new, switch, close) and browser instances (switch, add, rename, delete) from the phone too.
 * - Nothing the user types is logged or stored: input never goes to the browser log, the access log or the disk.
 * - The session is pinned to the user's own tab: the model keeps working in its own agent tabs in the background
 *   (browser-bridge.ts refuses only the user's tab), and an agent tab never takes the phone's view. The user may watch
 *   an agent tab (read only).
 *
 * Research: docs/RESEARCH_LOG.md "2026-11-29 — remote browser from the phone".
 */
/** The most frames a second sent to the phone (enough to sign in; less over a phone's connection). */
export const MAX_FPS = 10;

/** The most frames a second while a game runs with the game mode: the browser still works, lighter on the PC. */
export const GAME_FPS = 3;

/** The longest text one message may insert (a pasted password or address is far shorter). */
export const MAX_TEXT = 2000;

/**
 * Watchdog: when no frame went to the phone for this long (an unchanged page), the picture is sent again anyway. It
 * heals a phone that missed a frame, and keeps the connection busy so a tunnel (Cloudflare closes a WebSocket after
 * ~100 s of silence) does not drop it.
 */
export const KEYFRAME_MS = 8000;

/** After a start or a tab switch, how long the phone may go without a picture before it is told "waiting". */
export const WAIT_MS = 3000;

/**
 * The largest frame sent as it is. A bigger one makes the next frames narrower (a phone's connection, and a tunnel or
 * relay with a message limit, cope badly with half-megabyte frames); a frame already at {@link MIN_FRAME_WIDTH} is
 * sent anyway.
 */
export const MAX_FRAME_BYTES = 350 * 1024;

/** The narrowest picture a frame is shrunk to. */
export const MIN_FRAME_WIDTH = 360;

/**
 * What the phone sees: `live` (a normal picture), `blank` (the page paints one flat colour: an empty tab, a page still
 * loading, or a tab the computer did not paint) or `waiting` (no picture came for {@link WAIT_MS}).
 */
export type FrameStatus = "live" | "blank" | "waiting";

/** Counters for the main log's summary (sizes only: never what the page shows or what the user typed). */
export interface FrameStats {
  frames: number;
  bytes: number;
  maxBytes: number;
  empty: number;
  captureErrors: number;
  shrunk: number;
  width: number;
  status: FrameStatus | "";
}

/**
 * Makes an error or address safe for the main log: addresses keep only their origin (no path, query or fragment, which
 * can carry sign-in codes or personal data), and the text is cut short.
 *
 * @param text - The text (usually an error message).
 * @returns The text for the log.
 */
export function safeLogText(text: string): string {
  return text.replace(/\b([a-z][\w+.-]*:\/\/[^\s/?#]+)[^\s]*/gi, "$1").replace(/[\r\n]+/g, " ").slice(0, 200);
}

/** The page's viewport in CSS pixels, from the screencast's metadata. */
export interface PageView {
  width: number;
  height: number;
}

/** A point on the phone, relative to the picture as shown (with any zoom), and the picture's shown size. */
export interface PhonePoint {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Maps a point on the phone's picture to the page's CSS pixels. The phone measures the point against the picture's
 * bounding box, so its own zoom (pinch or the 2x toggle) is already in `w` and `h`.
 *
 * @param p - The point and the picture's shown size, in phone pixels.
 * @param view - The page's viewport in CSS pixels.
 * @returns The CSS point (clamped to the page), or undefined for a bad point.
 */
export function mapTap(p: PhonePoint, view: PageView): { x: number; y: number } | undefined {
  if (![p.x, p.y, p.w, p.h, view.width, view.height].every(Number.isFinite) || p.w <= 0 || p.h <= 0 || view.width <= 0 || view.height <= 0) return undefined;
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max - 1);
  return { x: Math.round(clamp((p.x / p.w) * view.width, view.width)), y: Math.round(clamp((p.y / p.h) * view.height, view.height)) };
}

/** The keys the phone's key row sends, with Electron's `sendInputEvent` key name for each. */
export const KEYS: Record<string, { accel: string; char?: string }> = {
  Enter: { accel: "Enter", char: "\r" },
  Backspace: { accel: "Backspace" },
  Tab: { accel: "Tab" },
  Escape: { accel: "Escape" },
  Delete: { accel: "Delete" },
  ArrowLeft: { accel: "Left" },
  ArrowUp: { accel: "Up" },
  ArrowRight: { accel: "Right" },
  ArrowDown: { accel: "Down" },
};

/** The colours a browser instance may have (the phone and the pane offer these). */
export const INSTANCE_COLORS = ["#4f8cff", "#2fbf71", "#f5a524", "#e5484d", "#a46bf5", "#14b8a6", "#ec4899", "#8b95a5"] as const;

/** One message from the phone. */
export type RemoteBrowserInput =
  | ({ type: "tap" } & PhonePoint)
  | ({ type: "scroll"; dx: number; dy: number } & PhonePoint)
  | { type: "text"; text: string }
  | { type: "key"; key: string; shift?: boolean }
  | { type: "nav"; what: "back" | "forward" | "reload" }
  | { type: "go"; url: string }
  | { type: "visible"; on: boolean }
  | { type: "keyframe" }
  | { type: "tab"; op: "new" | "select" | "close"; id?: number }
  | { type: "instance"; op: "use" | "add" | "rename" | "delete"; id?: string; name?: string; color?: string };

/** An instance id as the pane makes them ("default", or 8 hex digits). */
const INSTANCE_ID = /^(default|[0-9a-f]{8})$/;

/**
 * Checks one message from the phone (it comes over the network, so nothing is trusted).
 *
 * @param raw - The parsed JSON.
 * @returns The message, or undefined when it is not one.
 */
export function parseInput(raw: unknown): RemoteBrowserInput | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const m = raw as Record<string, unknown>;
  const num = (k: string) => (typeof m[k] === "number" && Number.isFinite(m[k]) ? (m[k] as number) : NaN);
  const point = { x: num("x"), y: num("y"), w: num("w"), h: num("h") };
  const pointOk = Object.values(point).every(Number.isFinite);
  switch (m.type) {
    case "tap":
      return pointOk ? { type: "tap", ...point } : undefined;
    case "scroll": {
      const dx = num("dx") || 0;
      const dy = num("dy") || 0;
      return pointOk ? { type: "scroll", ...point, dx: Math.max(-5000, Math.min(5000, dx)), dy: Math.max(-5000, Math.min(5000, dy)) } : undefined;
    }
    case "text":
      return typeof m.text === "string" && m.text.length > 0 ? { type: "text", text: m.text.slice(0, MAX_TEXT) } : undefined;
    case "key":
      return typeof m.key === "string" && m.key in KEYS ? { type: "key", key: m.key, ...(m.shift === true ? { shift: true } : {}) } : undefined;
    case "nav":
      return m.what === "back" || m.what === "forward" || m.what === "reload" ? { type: "nav", what: m.what } : undefined;
    case "go":
      return typeof m.url === "string" && m.url.trim() ? { type: "go", url: m.url.trim().slice(0, 4000) } : undefined;
    case "visible":
      return typeof m.on === "boolean" ? { type: "visible", on: m.on } : undefined;
    case "keyframe":
      return { type: "keyframe" };
    case "tab": {
      const id = Number.isInteger(m.id) && (m.id as number) > 0 ? (m.id as number) : undefined;
      if (m.op === "new") return { type: "tab", op: "new" };
      return (m.op === "select" || m.op === "close") && id ? { type: "tab", op: m.op, id } : undefined;
    }
    case "instance": {
      const id = typeof m.id === "string" && INSTANCE_ID.test(m.id) ? m.id : undefined;
      const name = typeof m.name === "string" ? m.name.trim().slice(0, 40) : "";
      const color = typeof m.color === "string" && (INSTANCE_COLORS as readonly string[]).includes(m.color) ? m.color : undefined;
      if (m.op === "add") return name ? { type: "instance", op: "add", name, ...(color ? { color } : {}) } : undefined;
      if (m.op === "rename") return id && (name || color) ? { type: "instance", op: "rename", id, ...(name ? { name } : {}), ...(color ? { color } : {}) } : undefined;
      return (m.op === "use" || m.op === "delete") && id ? { type: "instance", op: m.op, id } : undefined;
    }
    default:
      return undefined;
  }
}

/** One input event for a tab, in the page's CSS pixels (the pane turns it into Electron's `sendInputEvent`). */
export type PaneInput =
  | { kind: "tap"; x: number; y: number }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number }
  | { kind: "key"; key: string; shift?: boolean }
  | { kind: "text"; text: string };

/**
 * One picture of a tab, and the page's viewport in CSS pixels. `blank`: the picture is one flat colour. `unchanged`:
 * the pane saw the same picture as last time and encoded nothing (no `jpg`).
 */
export interface PaneFrame {
  jpg?: Buffer;
  unchanged?: boolean;
  width: number;
  height: number;
  blank?: boolean;
}

/** What a session needs from the pane (the route wires it to the browser bridge; tests use fakes). No CDP. */
export interface RemoteBrowserHost {
  /**
   * A picture of the tab, at most `maxWidth` device pixels wide (undefined when the tab is gone or paints nothing).
   * Without `force` the pane may answer `unchanged` instead of encoding the same picture again.
   */
  frame(tabId: number, maxWidth: number, force?: boolean): Promise<PaneFrame | undefined>;
  /** Sends one input event to the tab (the app's own input, no debugger). */
  input(tabId: number, ev: PaneInput): Promise<void>;
  /** Opens an address in the tab (the pane's own checks: web pages only, never KesherAI itself or files). */
  go(tabId: number, url: string): Promise<void>;
  /** Back, forward or reload in the tab. */
  nav(tabId: number, what: "back" | "forward" | "reload"): Promise<void>;
}

/** Where a session's output goes (the phone's WebSocket). */
export interface RemoteBrowserSink {
  /** A JPEG frame. */
  frame(jpg: Buffer): void;
  /** A small JSON message: the page's size, the picture's status, an error, the end. */
  message(m: Record<string, unknown>): void;
  /** Whether the connection can take another frame now (false while earlier frames are still being sent). */
  ready(): boolean;
}

/** The message when the phone tries to act on a tab the model uses. */
export const WATCH_ONLY_MESSAGE = "This is the model's tab: you can watch it here. Switch to one of your own tabs to use the browser.";

/** The message when a tap comes before the page's first picture (its size is not known yet). */
export const NO_VIEW_MESSAGE = "The page's picture has not arrived yet: try again in a moment.";

/**
 * One phone driving one tab of the pane (the user's own tab; it can switch to another tab or instance).
 */
export class RemoteBrowserSession {
  private visible = true;
  private stopped = false;
  private busy = false;
  private lastSent = 0;
  /** When a frame last went to the phone (the watchdog's clock). */
  private lastFrameAt = 0;
  /** When the session started or last switched tabs (for the "waiting" status). */
  private since = 0;
  private last: Buffer | undefined;
  private view: PageView = { width: 0, height: 0 };
  private timer: ReturnType<typeof setInterval> | undefined;
  private watching = false;
  /** The width the frames are shrunk to after an oversize frame (0: the phone's own width). */
  private cap = 0;
  private status: FrameStatus | "" = "";
  private loggedError = false;
  private stats = RemoteBrowserSession.zero();

  /**
   * @param host - The pane.
   * @param tabId - The user's tab the phone drives.
   * @param sink - The phone's connection.
   * @param opts - `width`: the phone's picture width in device pixels (capped at 1280); `now`: the clock and
   *   `frameMs`: how often a frame is tried (tests); `log`: a line for the main log (status changes, the first capture
   *   error; never page content); `fps`: the frame rate now (default {@link MAX_FPS}; lower in the game mode).
   */
  constructor(
    private host: RemoteBrowserHost,
    private tab: number,
    private sink: RemoteBrowserSink,
    private opts: { width?: number; now?: () => number; frameMs?: number; log?: (line: string) => void; fps?: () => number } = {},
  ) {}

  private static zero(): FrameStats {
    return { frames: 0, bytes: 0, maxBytes: 0, empty: 0, captureErrors: 0, shrunk: 0, width: 0, status: "" };
  }

  /** @returns The tab the phone shows now. */
  get tabId(): number {
    return this.tab;
  }

  /** @returns Whether the phone only watches its tab (one of the model's). */
  get watchOnly(): boolean {
    return this.watching;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /** The frame rate now: {@link MAX_FPS}, or what `opts.fps` says (1..MAX_FPS). */
  fps(): number {
    const f = this.opts.fps?.() ?? MAX_FPS;
    return Number.isFinite(f) ? Math.min(Math.max(f, 1), MAX_FPS) : MAX_FPS;
  }

  /** The width frames are asked for: the phone's (200..1280), narrower after an oversize frame. */
  width(): number {
    const own = Math.min(Math.max(Math.round(this.opts.width ?? 780), 200), 1280);
    return this.cap ? Math.min(own, this.cap) : own;
  }

  /** Starts the frames (the first one at once). */
  async start(): Promise<void> {
    this.since = this.now();
    this.timer = setInterval(() => void this.tick(), this.opts.frameMs ?? 1000 / MAX_FPS);
    this.timer.unref?.();
    await this.tick();
  }

  /** Ends the session: no more frames. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
  }

  /**
   * Sends a fresh picture at the next chance even if the page did not change (a reconnect, a tab switch, the phone's
   * view shown again, or the phone asking after a white or missing picture).
   */
  keyframe(): void {
    this.last = undefined;
    this.lastSent = 0;
    void this.tick();
  }

  /**
   * Shows another tab (the user switched tabs or instances). The page's size is kept until the new tab's first frame
   * (all tabs share the pane's size), so a tap right after the switch is not lost.
   *
   * @param tabId - The tab.
   * @param watchOnly - True for one of the model's tabs: shown, but the phone's input is refused there.
   */
  switchTo(tabId: number, watchOnly = false): void {
    this.tab = tabId;
    this.watching = watchOnly;
    this.since = this.now();
    this.keyframe();
  }

  /**
   * The phone's view was hidden or shown (the app went to the background, the screen locked): no frames while hidden,
   * so nothing is captured or sent for a view no one sees. Shown again: a fresh picture at once.
   *
   * @param on - Whether the view is visible.
   */
  setVisible(on: boolean): void {
    this.visible = on;
    if (on) {
      this.since = this.now();
      this.keyframe();
    }
  }

  private setStatus(s: FrameStatus): void {
    if (s === this.status) return;
    this.status = s;
    this.sink.message({ type: "status", status: s });
    if (s !== "live") this.opts.log?.(`tab ${this.tab}: picture ${s}`);
  }

  /**
   * The counters since the last call (for the 30 s summary in the main log), then starts new ones.
   *
   * @returns Frames and bytes sent, the largest frame, empty captures, capture errors, shrinks, the width and status.
   */
  takeStats(): FrameStats {
    const out = { ...this.stats, width: this.width(), status: this.status };
    this.stats = RemoteBrowserSession.zero();
    return out;
  }

  /**
   * One frame, when its turn comes: the view visible, the connection free, the last one older than 1/MAX_FPS s and
   * no capture already running. An unchanged picture is not sent again, except by the watchdog ({@link KEYFRAME_MS}).
   * An oversize frame is not sent: the next ones are captured narrower.
   */
  async tick(): Promise<void> {
    if (this.stopped || !this.visible || this.busy || !this.sink.ready()) return;
    const now = this.now();
    if (now - this.lastSent < 1000 / this.fps()) return;
    if (now - this.lastFrameAt >= KEYFRAME_MS) this.last = undefined;
    this.busy = true;
    const tab = this.tab;
    try {
      const width = this.width();
      // A keyframe is due (first picture, the watchdog, a reconnect): the pane must encode even an unchanged page.
      const f = await this.host.frame(tab, width, this.last === undefined);
      if (this.stopped || !this.visible || tab !== this.tab) return;
      if (!f) {
        this.stats.empty++;
        if (now - this.since >= WAIT_MS && now - this.lastFrameAt >= WAIT_MS) this.setStatus("waiting");
        return;
      }
      this.lastSent = now;
      if (f.width > 0 && f.height > 0 && (f.width !== this.view.width || f.height !== this.view.height)) {
        this.view = { width: f.width, height: f.height };
        this.sink.message({ type: "view", width: f.width, height: f.height });
      }
      if (f.unchanged || !f.jpg) {
        this.setStatus(f.blank ? "blank" : "live");
        return;
      }
      if (f.jpg.length > MAX_FRAME_BYTES && width > MIN_FRAME_WIDTH) {
        this.cap = Math.max(MIN_FRAME_WIDTH, Math.floor(width * Math.sqrt(MAX_FRAME_BYTES / f.jpg.length) * 0.9));
        this.stats.shrunk++;
        this.lastSent = 0;
        return;
      }
      this.setStatus(f.blank ? "blank" : "live");
      if (this.last?.equals(f.jpg)) return;
      this.last = f.jpg;
      this.lastFrameAt = now;
      this.stats.frames++;
      this.stats.bytes += f.jpg.length;
      this.stats.maxBytes = Math.max(this.stats.maxBytes, f.jpg.length);
      this.sink.frame(f.jpg);
    } catch (err) {
      this.stats.captureErrors++;
      if (!this.loggedError) this.opts.log?.(`capture failed on tab ${tab}: ${safeLogText((err as Error).message ?? String(err))}`);
      this.loggedError = true;
      if (now - this.since >= WAIT_MS && now - this.lastFrameAt >= WAIT_MS) this.setStatus("waiting");
    } finally {
      this.busy = false;
    }
  }

  /** @returns The page's viewport as last seen (CSS pixels). */
  pageView(): PageView {
    return this.view;
  }

  /**
   * Carries out one message from the phone. Text is passed to the page and forgotten: never logged or kept.
   * Tab and instance messages are the route's (routes/remote-browser.ts), not the session's.
   *
   * @param m - The checked message.
   */
  async input(m: RemoteBrowserInput): Promise<void> {
    if (this.stopped || m.type === "tab" || m.type === "instance") return;
    if (m.type === "visible") return this.setVisible(m.on);
    if (m.type === "keyframe") return this.keyframe();
    if (this.watching) throw new Error(WATCH_ONLY_MESSAGE);
    if (m.type === "go" || m.type === "nav") {
      await (m.type === "go" ? this.host.go(this.tab, m.url) : this.host.nav(this.tab, m.what));
      // A new page: a fresh picture as soon as it paints.
      this.since = this.now();
      return this.keyframe();
    }
    if (m.type === "text") return this.host.input(this.tab, { kind: "text", text: m.text });
    if (m.type === "key") return this.host.input(this.tab, { kind: "key", key: m.key, ...(m.shift ? { shift: true } : {}) });
    const at = mapTap(m, this.view);
    if (!at) {
      // No picture yet, so no page size to map the tap to: say so and ask for one (never drop it silently).
      this.keyframe();
      throw new Error(NO_VIEW_MESSAGE);
    }
    if (m.type === "scroll") return this.host.input(this.tab, { kind: "wheel", ...at, dx: m.dx, dy: m.dy });
    return this.host.input(this.tab, { kind: "tap", ...at });
  }
}
