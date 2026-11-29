/**
 * "Open the PC's browser" (Roee, 29.11): the owner drives KesherAI's own browser pane from their paired phone, live,
 * for example to sign in to a Google account there without being at the computer.
 *
 * - One session at a time, for one tab of the pane, started explicitly from the phone (the route in
 *   routes/remote-browser.ts checks that the caller is the owner's paired phone).
 * - Frames: CDP `Page.startScreencast` (JPEG, scaled to the phone's width), sent at most {@link MAX_FPS} times a second
 *   and only while the phone's view is visible; when the tab does not paint (the window is hidden) a slow
 *   `Page.captureScreenshot` fallback keeps a picture coming.
 * - Input: taps and scrolls (phone pixels mapped to the page's CSS pixels), text with `Input.insertText` (Hebrew and
 *   any IME work; this is the human typing, so password fields ARE allowed here, unlike the model's tools), keys,
 *   back / forward / reload and the address bar.
 * - Nothing the user types is logged or stored: input never goes to the browser log, the access log or the disk.
 * - While a session runs, the model's browser tools are refused on the pane (browser-bridge.ts `setDriving`).
 *
 * Research: docs/RESEARCH_LOG.md "2026-11-29 — remote browser from the phone".
 */
import type { CdpTransport } from "./cdp.js";

/** The most frames a second sent to the phone (enough to sign in; less over a phone's connection). */
export const MAX_FPS = 10;

/** The longest text one message may insert (a pasted password or address is far shorter). */
export const MAX_TEXT = 2000;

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

/** The keys the phone's key row sends, with what `Input.dispatchKeyEvent` needs for each. */
export const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Backspace: { code: "Backspace", keyCode: 8 },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
};

/** One message from the phone. */
export type RemoteBrowserInput =
  | ({ type: "tap" } & PhonePoint)
  | ({ type: "scroll"; dx: number; dy: number } & PhonePoint)
  | { type: "text"; text: string }
  | { type: "key"; key: string; shift?: boolean }
  | { type: "nav"; what: "back" | "forward" | "reload" }
  | { type: "go"; url: string }
  | { type: "visible"; on: boolean };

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
    default:
      return undefined;
  }
}

/** What a session needs from the pane (the route wires it to the browser bridge; tests use fakes). */
export interface RemoteBrowserHost {
  /** The tab's CDP connection (undefined while its developer tools are open). */
  transport(tabId: number): CdpTransport | undefined;
  /** Runs a capture while the tab is painted (a hidden tab is moved where it paints). */
  painted<T>(tabId: number, fn: () => Promise<T>): Promise<T>;
  /** Opens an address in the tab (the pane's own checks: web pages only, never KesherAI itself or files). */
  go(tabId: number, url: string): Promise<void>;
  /** Back, forward or reload in the tab. */
  nav(tabId: number, what: "back" | "forward" | "reload"): Promise<void>;
}

/** Where a session's output goes (the phone's WebSocket). */
export interface RemoteBrowserSink {
  /** A JPEG frame. */
  frame(jpg: Buffer): void;
  /** A small JSON message: the page's size, an error, the end. */
  message(m: Record<string, unknown>): void;
  /** Whether the connection can take another frame now (false while earlier frames are still being sent). */
  ready(): boolean;
}

/**
 * One phone driving one tab of the pane.
 */
export class RemoteBrowserSession {
  private visible = true;
  private casting = false;
  private stopped = false;
  private lastSent = 0;
  private lastFrame = 0;
  private view: PageView = { width: 0, height: 0 };
  private offEvents: (() => void) | undefined;
  private fallback: ReturnType<typeof setInterval> | undefined;

  /**
   * @param host - The pane.
   * @param tabId - The tab the phone drives.
   * @param sink - The phone's connection.
   * @param opts - `width`: the phone's picture width in device pixels (capped at 1280); `now`: the clock (tests).
   */
  constructor(
    private host: RemoteBrowserHost,
    readonly tabId: number,
    private sink: RemoteBrowserSink,
    private opts: { width?: number; now?: () => number; fallbackMs?: number } = {},
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private cdp(): CdpTransport {
    const t = this.host.transport(this.tabId);
    if (!t) throw new Error("KesherAI cannot reach this tab now (are its developer tools open on the computer? close them and try again).");
    return t;
  }

  /** Starts the frames (and the fallback for a tab that does not paint). */
  async start(): Promise<void> {
    const t = this.cdp();
    this.offEvents = t.onEvent((method, params) => {
      if (method === "Page.screencastFrame") void this.onFrame(params);
    });
    await this.setCasting(true);
    const every = this.opts.fallbackMs ?? 700;
    this.fallback = setInterval(() => void this.poll(), every);
    this.fallback.unref?.();
  }

  /** Ends the session: stops the frames and lets go of the tab. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.fallback);
    this.offEvents?.();
    await this.setCasting(false);
  }

  /**
   * The phone's view was hidden or shown (the app went to the background, the screen locked): no frames while hidden,
   * so nothing is captured or sent for a view no one sees.
   *
   * @param on - Whether the view is visible.
   */
  async setVisible(on: boolean): Promise<void> {
    this.visible = on;
    await this.setCasting(on);
  }

  private async setCasting(on: boolean): Promise<void> {
    if (on === this.casting || (on && this.stopped)) return;
    this.casting = on;
    const t = this.host.transport(this.tabId);
    if (!t) return;
    const width = Math.min(Math.max(Math.round(this.opts.width ?? 780), 200), 1280);
    await t.send(on ? "Page.startScreencast" : "Page.stopScreencast", on ? { format: "jpeg", quality: 60, maxWidth: width, maxHeight: width * 3, everyNthFrame: 1 } : {}).catch(() => undefined);
  }

  /** One screencast frame: always acknowledged (Chromium sends the next one only then), sent when its turn comes. */
  private async onFrame(p: Record<string, unknown>): Promise<void> {
    const t = this.host.transport(this.tabId);
    void t?.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => undefined);
    this.lastFrame = this.now();
    const meta = (p.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
    if (typeof p.data === "string") this.send(Buffer.from(p.data, "base64"), { width: Number(meta.deviceWidth), height: Number(meta.deviceHeight) });
  }

  /** The fallback: when no screencast frame came for a while (the tab does not paint), one capture. */
  private async poll(): Promise<void> {
    if (this.stopped || !this.visible || this.now() - this.lastFrame < 1500 || !this.sink.ready()) return;
    try {
      const t = this.cdp();
      const shot = await this.host.painted(this.tabId, async () => {
        const m = (await t.send("Page.getLayoutMetrics")) as { cssLayoutViewport?: { clientWidth: number; clientHeight: number } };
        const r = (await t.send("Page.captureScreenshot", { format: "jpeg", quality: 55 })) as { data?: string };
        return { m, data: r.data };
      });
      if (shot.data) this.send(Buffer.from(shot.data, "base64"), { width: Number(shot.m.cssLayoutViewport?.clientWidth), height: Number(shot.m.cssLayoutViewport?.clientHeight) });
    } catch {
      // The next poll tries again; a lasting problem shows in the phone's input errors.
    }
  }

  /** Sends a frame if the view is visible, the connection is free and the last frame is older than 1/MAX_FPS s. */
  private send(jpg: Buffer, view: PageView): void {
    if (this.stopped || !this.visible || !this.sink.ready()) return;
    const now = this.now();
    if (now - this.lastSent < 1000 / MAX_FPS) return;
    this.lastSent = now;
    if (view.width > 0 && view.height > 0 && (view.width !== this.view.width || view.height !== this.view.height)) {
      this.view = view;
      this.sink.message({ type: "view", width: view.width, height: view.height });
    }
    this.sink.frame(jpg);
  }

  /** @returns The page's viewport as last seen (CSS pixels). */
  pageView(): PageView {
    return this.view;
  }

  /**
   * Carries out one message from the phone. Text is passed to the page and forgotten: never logged or kept.
   *
   * @param m - The checked message.
   */
  async input(m: RemoteBrowserInput): Promise<void> {
    if (this.stopped) return;
    if (m.type === "visible") return this.setVisible(m.on);
    if (m.type === "go") return this.host.go(this.tabId, m.url);
    if (m.type === "nav") return this.host.nav(this.tabId, m.what);
    const t = this.cdp();
    if (m.type === "text") {
      await t.send("Input.insertText", { text: m.text });
      return;
    }
    if (m.type === "key") {
      const k = KEYS[m.key]!;
      const base = { key: m.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: m.shift ? 8 : 0 };
      await t.send("Input.dispatchKeyEvent", { ...base, type: k.text ? "keyDown" : "rawKeyDown", ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
      await t.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
      return;
    }
    const at = mapTap(m, this.view);
    if (!at) return;
    if (m.type === "scroll") {
      await t.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: m.dx, deltaY: m.dy });
      return;
    }
    await t.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    await t.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
    await t.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
  }
}
