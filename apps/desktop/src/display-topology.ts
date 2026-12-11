/**
 * Live monitor topology for a remote peer over a WebRTC DataChannel: on start and whenever a monitor is
 * added, removed, moved, resized or rescaled, the full `DisplayMap` JSON (per-monitor bounds, DPI `scaleFactor`,
 * primary flag) is sent so the phone always maps taps to the right desktop pixels.
 *
 * Research: docs/research/gemini/gemini-2026-11-30-remote-control-of-a-pc-with-se.md (task 1 of 5). Language and
 * weight: TypeScript on Electron's own `screen` events — no native code, no extra dependency; the heavy native
 * capture (Rust, hardware H.264) is a later task. The `screen` API and the channel are injected, so tests run
 * without Electron or WebRTC.
 */
import type { DisplayInfo, Rect } from "@kesher/core";
import { listDisplays, type ElectronDisplay, type ScreenApi } from "./displays.js";

/** The wire format sent over the DataChannel: the monitors and a key that changes on any topology change. */
export interface DisplayMap {
  /** "display-map" — so the peer can tell this message apart from others on the same channel. */
  type: "display-map";
  displays: DisplayInfo[];
  /** Short key of the topology (`topologyKey`): the peer asks for the list again only when it changes. */
  key: string;
  /** When this map was read (ms since the epoch). */
  at: number;
}

/** The minimal part of Electron's `screen` this service uses (plus the change events). */
export interface TopologyScreenApi extends ScreenApi {
  on(event: "display-added" | "display-removed" | "display-metrics-changed", listener: () => void): unknown;
  off(event: "display-added" | "display-removed" | "display-metrics-changed", listener: () => void): unknown;
}

/** The minimal part of a WebRTC `RTCDataChannel` this service uses. */
export interface TopologyChannel {
  readyState: string;
  send(data: string): void;
}

/**
 * Builds one `DisplayMap` from the current displays: bounds, DPI scale factor and which one is primary.
 *
 * @param screen - Electron's `screen` (or a test double).
 * @param platform - `process.platform` ("win32" needs the DIP-to-pixel input rect).
 */
export function buildDisplayMap(screen: ScreenApi, platform: NodeJS.Platform, now = Date.now()): DisplayMap {
  const displays = listDisplays(screen, platform);
  const key = displays
    .map((d) => `${d.id}:${d.bounds.x},${d.bounds.y},${d.bounds.width},${d.bounds.height},${d.scaleFactor},${d.primary ? 1 : 0}`)
    .join("|");
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
  return { type: "display-map", displays, key: Math.abs(hash).toString(16), at: now };
}

/**
 * Watches Electron's `screen` and sends the `DisplayMap` over a WebRTC DataChannel: once on start (so the peer
 * gets the topology even when nothing changed) and again on every display event. Stops with {@link stop}.
 */
export class DisplayTopologyService {
  private readonly screen: TopologyScreenApi;
  private readonly platform: NodeJS.Platform;
  private readonly channels = new Set<TopologyChannel>();
  private readonly onChange = () => this.broadcast();
  private started = false;

  /**
   * @param screen - Electron's `screen`.
   * @param platform - `process.platform` (the input rect is physical pixels on Windows only).
   */
  constructor(screen: TopologyScreenApi, platform: NodeJS.Platform = process.platform) {
    this.screen = screen;
    this.platform = platform;
  }

  /**
   * Subscribes to the display events and sends the current map to every channel already attached.
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) {
      this.screen.on(event, this.onChange);
    }
    this.broadcast();
  }

  /**
   * Unsubscribes from the display events and stops sending.
   */
  stop(): void {
    if (!this.started) return;
    this.started = false;
    for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) {
      this.screen.off(event, this.onChange);
    }
  }

  /**
   * Attaches a peer's DataChannel: it gets the current map at once and every later change while open.
   *
   * @param channel - The WebRTC DataChannel (or a test double).
   */
  attach(channel: TopologyChannel): void {
    this.channels.add(channel);
    this.send(channel);
  }

  /**
   * Detaches a peer's DataChannel (e.g. its `onclose` fired).
   *
   * @param channel - The channel to detach.
   */
  detach(channel: TopologyChannel): void {
    this.channels.delete(channel);
  }

  /** Sends the current map to every attached open channel. */
  private broadcast(): void {
    for (const channel of this.channels) this.send(channel);
  }

  /**
   * Sends the current map to one channel, skipping it while it is not open (it gets the map on `attach` /
   * the next change once it opens).
   *
   * @param channel - The channel to send to.
   */
  private send(channel: TopologyChannel): void {
    if (channel.readyState !== "open") return;
    const map = buildDisplayMap(this.screen, this.platform);
    channel.send(JSON.stringify(map));
  }
}

/** Re-exported for callers that build the map themselves. */
export type { ElectronDisplay, Rect };
