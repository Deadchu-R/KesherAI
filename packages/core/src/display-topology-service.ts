/**
 * The monitors' topology — every monitor's bounds, its DPI `scaleFactor` and which one is the primary — read from
 * Electron's `screen` and pushed as JSON over a WebRTC `DataChannel`, so the phone knows the monitors the moment
 * the connection opens and again whenever one is plugged in, unplugged, moved, resized or rescaled. Research:
 * docs/research/gemini/gemini-2026-11-30-remote-control-of-a-pc-with-se.md. Language and weight: TypeScript in
 * Electron's main process on the connection that already exists — no thread, no polling, the screen tells us on
 * change; the native capture of the same data (DXGI / ScreenCaptureKit / PipeWire) is a later, larger task.
 *
 * The core has no import of `electron`: the desktop app passes its own `electron.screen` (which satisfies
 * {@link DisplayTopologyScreen}) and the connection's channel (which satisfies {@link DisplayTopologyChannel}),
 * so this file runs and tests the same with a fake screen in Node.
 */
import { topologyKey, type DisplayInfo, type Rect } from "./displays.js";

/** The screen events the service listens to (all three mean "the monitors changed"). */
export type DisplayChangeEvent = "display-added" | "display-removed" | "display-metrics-changed";

/** One monitor as Electron's `screen` reports it: bounds and size in DIP, `scaleFactor` = physical px per DIP. */
export interface DisplayTopologyDisplay {
  id: number;
  label?: string;
  bounds: Rect;
  size: { width: number; height: number };
  scaleFactor: number;
}

/**
 * The part of Electron's `screen` this service reads and listens to. `electron.screen` satisfies it as it is
 * (its `on` / `off` take these same three event names).
 */
export interface DisplayTopologyScreen {
  /** Every monitor now. */
  getAllDisplays(): DisplayTopologyDisplay[];
  /** The monitor Windows or macOS considers the main one. */
  getPrimaryDisplay(): DisplayTopologyDisplay;
  /** Windows only: DIP to physical screen pixels (knows mixed DPI). */
  dipToScreenRect?(window: null, rect: Rect): Rect;
  /** A monitor was plugged in, unplugged, moved, resized or rescaled. */
  on(event: DisplayChangeEvent, listener: () => void): unknown;
  /** Stop listening to one of those events (the same listener function). */
  off(event: DisplayChangeEvent, listener: () => void): unknown;
}

/**
 * The part of a WebRTC `RTCDataChannel` the service sends on; the connection's data channel satisfies it.
 * Only text frames: one JSON message per frame.
 */
export interface DisplayTopologyChannel {
  /** Nothing is sent unless this is `"open"` or absent — `send` on a closing channel throws. */
  readonly readyState?: string;
  /** One JSON message, as text. */
  send(data: string): void;
}

/** One message over the channel: the whole map at once, tagged so a shared channel can tell it apart. */
export interface DisplayMap {
  /** Always `"display-map"` — the phone's channel may carry other kinds of message later. */
  type: "display-map";
  /** Changes whenever a monitor is added, removed, moved, resized or rescaled: compare, don't diff. */
  key: string;
  /** The primary monitor's id (`getPrimaryDisplay()`); empty only when the screen reports no monitors. */
  primary: string;
  /** Every monitor, numbered left to right: bounds (DIP), DPI scale, input rectangle, primary flag. */
  displays: DisplayInfo[];
}

/**
 * Keeps one {@link DisplayMap} of `electron.screen` and pushes it over every attached WebRTC `DataChannel`:
 * once when {@link DisplayTopologyService.start} runs, and again on every screen change — but only when the map
 * really changed, because the screen repeats itself (a metrics change fires even when nothing moved).
 */
export class DisplayTopologyService {
  private readonly screen: DisplayTopologyScreen;
  private readonly platform: string;
  private readonly channels = new Set<DisplayTopologyChannel>();
  /** Same function every time, so `off` can find it again in {@link DisplayTopologyService.stop}. */
  private readonly changed = (): void => this.onScreenChange();
  private map: DisplayMap | undefined;
  private listening = false;

  /**
   * @param screen - The app's `electron.screen` (the list, the primary monitor and the change events).
   * @param platform - `process.platform`, for the input rectangle's units (physical pixels on Windows, points
   *   on macOS, DIP elsewhere — see `inputRect` in displays.ts).
   */
  constructor(screen: DisplayTopologyScreen, platform: string) {
    this.screen = screen;
    this.platform = platform;
  }

  /**
   * Read the monitors now, without sending anything (a request for the list, a test, a UI).
   *
   * @returns The map as it is at this moment.
   */
  snapshot(): DisplayMap {
    return this.read();
  }

  /**
   * Read the monitors and send the map to every attached channel, whether or not it changed — the first map of
   * the session, and the way a channel that opened late asks for it.
   *
   * @returns The map that was sent.
   */
  publish(): DisplayMap {
    const map = this.read();
    this.map = map;
    for (const channel of [...this.channels]) this.send(channel, map);
    return map;
  }

  /**
   * Begin: publish the first map, then listen to the screen's change events (call once, after the app is ready —
   * `screen` throws before `app.whenReady()`). Calling it twice does nothing.
   */
  start(): void {
    if (this.listening) return;
    this.publish();
    this.screen.on("display-added", this.changed);
    this.screen.on("display-removed", this.changed);
    this.screen.on("display-metrics-changed", this.changed);
    this.listening = true;
  }

  /**
   * Stop listening (the channels stay attached, so {@link DisplayTopologyService.publish} still works).
   */
  stop(): void {
    if (!this.listening) return;
    this.screen.off("display-added", this.changed);
    this.screen.off("display-removed", this.changed);
    this.screen.off("display-metrics-changed", this.changed);
    this.listening = false;
  }

  /**
   * Attach one channel: it gets the current map at once when it is open. A channel still `connecting` gets
   * nothing from this call — call {@link DisplayTopologyService.publish} when it opens.
   *
   * @param channel - The connection's data channel.
   */
  attach(channel: DisplayTopologyChannel): void {
    this.channels.add(channel);
    if (!this.map) this.map = this.read();
    this.send(channel, this.map);
  }

  /**
   * Detach one channel (the phone hung up): nothing more is sent to it.
   *
   * @param channel - The channel given to {@link DisplayTopologyService.attach}.
   */
  detach(channel: DisplayTopologyChannel): void {
    this.channels.delete(channel);
  }

  /** The monitors now: the list from the screen, the primary one's id and the key that changes with them. */
  private read(): DisplayMap {
    const displays = readDisplays(this.screen, this.platform);
    return { type: "display-map", key: topologyKey(displays), primary: displays.find((d) => d.primary)?.id ?? "", displays };
  }

  /** A screen event: rebuild the map and send it only when it differs from the one already sent. */
  private onScreenChange(): void {
    const map = this.read();
    if (map.key === this.map?.key) return;
    this.map = map;
    for (const channel of [...this.channels]) this.send(channel, map);
  }

  /**
   * One message to one channel: a closed channel is dropped from the set, a not-yet-open one waits, and a send
   * that throws anyway (it closed in between) never reaches the screen's event handler.
   *
   * @param channel - Where to send.
   * @param map - The map, as JSON.
   */
  private send(channel: DisplayTopologyChannel, map: DisplayMap): void {
    if (channel.readyState === "closed") {
      this.channels.delete(channel);
      return;
    }
    if (channel.readyState !== undefined && channel.readyState !== "open") return;
    try {
      channel.send(JSON.stringify(map));
    } catch {
      // the channel went away in the middle; the next event or publish sees it gone or tries again
    }
  }
}

/**
 * Where a monitor is in the input code's units (packages/core/src/computer.ts): physical pixels on Windows (that
 * code is per-monitor DPI aware), points on macOS, DIP × scale elsewhere — the same rule the desktop app uses for
 * the pictures (apps/desktop/src/displays.ts `inputRect`), so both sides read one map.
 *
 * @param platform - `process.platform`.
 * @param bounds - The monitor's bounds in DIP.
 * @param scaleFactor - The monitor's DPI scale.
 * @param toScreen - Windows' exact DIP → physical converter, when the screen has one.
 * @returns The rectangle in the input code's units.
 */
function inputRect(platform: string, bounds: Rect, scaleFactor: number, toScreen?: (r: Rect) => Rect): Rect {
  if (platform === "darwin") return { ...bounds };
  if (platform === "win32" && toScreen) {
    try {
      return toScreen(bounds);
    } catch {
      // fall through to the plain scale
    }
  }
  const s = scaleFactor > 0 ? scaleFactor : 1;
  return { x: Math.round(bounds.x * s), y: Math.round(bounds.y * s), width: Math.round(bounds.width * s), height: Math.round(bounds.height * s) };
}

/**
 * The monitors from `electron.screen`, numbered 1, 2, 3… left to right then top to bottom — the same list the
 * desktop app builds for the pictures, so the phone sees one map from both (`listDisplays` in
 * apps/desktop/src/displays.ts is this same mapping; the core cannot import the app).
 *
 * @param screen - The app's `electron.screen`.
 * @param platform - `process.platform`.
 * @returns One {@link DisplayInfo} per monitor, sorted and numbered.
 */
function readDisplays(screen: DisplayTopologyScreen, platform: string): DisplayInfo[] {
  const primary = screen.getPrimaryDisplay().id;
  const toScreen = screen.dipToScreenRect ? (r: Rect) => screen.dipToScreenRect!(null, r) : undefined;
  return screen
    .getAllDisplays()
    .map((d) => {
      const px = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
      const name = (d.label ?? "").replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 40);
      return { id: String(d.id), label: name || `${px.width}×${px.height}`, bounds: { ...d.bounds }, input: inputRect(platform, d.bounds, d.scaleFactor, toScreen), scaleFactor: d.scaleFactor, primary: d.id === primary };
    })
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => ({ ...d, index: i + 1 }));
}
