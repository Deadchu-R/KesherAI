/**
 * The native capture path for the phone's remote viewer, on the server side: the Rust addon (native/remote-capture)
 * captures one monitor on the GPU and hands over H.264 access units, which the live WebSocket sends exactly like the
 * FFmpeg path's. JPEG (remote-desktop.ts) stays the default and the fallback: this is used only when the desktop app
 * found a working addon and said so (the `KESHER_NATIVE_ADDON` variable, set by apps/desktop/src/main.ts for the server
 * process), and three failures in a row drop it until restart. Plan and measurements: docs/REMOTE_CAPTURE.md.
 *
 * Everything here is pure or takes the addon as an argument, so it is tested with a fake addon on any platform.
 */
import { basename } from "node:path";
import type { DisplayInfo } from "./displays.js";

/** The addon API version this server speaks (the Rust side's `API_VERSION`). */
export const NATIVE_LIVE_API_VERSION = 1;

/** A monitor as the capture API sees it (desktop pixels). */
export interface NativeOutput {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

/** One encoded picture from the addon. */
export interface NativeFrame {
  data: Buffer;
  key: boolean;
  codec?: string | null;
  width: number;
  height: number;
}

/** What the addon exports (native/remote-capture/node/src/lib.rs). */
export interface NativeAddon {
  apiVersion(): number;
  outputs(): NativeOutput[];
  open(outputId: string): void;
  nextFrame(timeoutMs: number): NativeFrame | null;
  keyframe(): void;
  setBitrate(kbps: number): void;
  close(): void;
}

/** The only file names the server loads (the desktop app puts the file in its own resources; never a free path). */
const ADDON_NAME = /^kesher-remote-capture-(win32|darwin|linux)-(x64|arm64)\.node$/;

/**
 * Loads the addon the desktop app named, or says why not. Never throws.
 *
 * @param file - The value of `KESHER_NATIVE_ADDON` (empty: native is off).
 * @param load - Node's `require` (a test gives its own).
 */
export function loadNativeAddon(file: string | undefined, load: (f: string) => unknown): NativeAddon | undefined {
  if (!file || !ADDON_NAME.test(basename(file.replace(/\\/g, "/")))) return undefined;
  try {
    const m = load(file) as Partial<NativeAddon> | undefined;
    const fns: Array<keyof NativeAddon> = ["apiVersion", "outputs", "open", "nextFrame", "keyframe", "setBitrate", "close"];
    if (!m || fns.some((f) => typeof m[f] !== "function")) return undefined;
    return m.apiVersion!() === NATIVE_LIVE_API_VERSION ? (m as NativeAddon) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Which capture output shows each Electron monitor. Sizes are compared in physical pixels (the monitor's DIP size times
 * its scale, within 2 px); monitors of the same size are paired in reading order (left to right, then top to bottom),
 * so two identical monitors keep their order. A monitor with no output (or an output with no monitor) is left out.
 *
 * @param displays - The monitors from the desktop app.
 * @param outputs - From the addon.
 * @returns Monitor id to output id.
 */
export function matchOutputs(displays: DisplayInfo[], outputs: NativeOutput[]): Map<string, string> {
  const order = <T extends { x: number; y: number }>(a: T, b: T) => a.y - b.y || a.x - b.x;
  const ds = [...displays].sort((a, b) => order({ x: a.input.x, y: a.input.y }, { x: b.input.x, y: b.input.y }));
  const os = [...outputs].sort(order);
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const d of ds) {
    const w = Math.round(d.bounds.width * d.scaleFactor);
    const h = Math.round(d.bounds.height * d.scaleFactor);
    const o = os.find((x) => !used.has(x.id) && Math.abs(x.width - w) <= 2 && Math.abs(x.height - h) <= 2);
    if (o) {
      used.add(o.id);
      out.set(d.id, o.id);
    }
  }
  return out;
}

/** One access unit for the WebSocket: the same fields the FFmpeg path sends. */
export interface NativeUnit {
  data: Buffer;
  key: boolean;
  codec?: string;
  width: number;
  height: number;
}

/**
 * One live native session: the chosen monitor, switching with a forced keyframe, and the "three failures in a row
 * and native is off" rule. Every call that can fail returns undefined / false instead of throwing, so the caller
 * just uses JPEG for that picture.
 */
export class NativeLive {
  private shown: string | undefined;
  private failures = 0;
  private off = false;
  /** Why native was dropped, once it was (for the log). */
  reason: string | undefined;

  /**
   * @param addon - From {@link loadNativeAddon}.
   * @param limit - Failures in a row before native is dropped.
   */
  constructor(private readonly addon: NativeAddon, private readonly limit = 3) {}

  /** Whether native is still in use. */
  get active(): boolean {
    return !this.off;
  }

  /** The capture output shown now. */
  get current(): string | undefined {
    return this.shown;
  }

  private fail(err: unknown): undefined {
    if (++this.failures >= this.limit) {
      this.off = true;
      this.reason = String((err as Error)?.message ?? err).slice(0, 120);
      this.close();
    }
    return undefined;
  }

  /**
   * The next picture of a monitor: opens it (the first picture after a switch is a keyframe) and waits at most
   * `timeoutMs` for the screen to change.
   *
   * @param displays - The monitors now.
   * @param displayId - The monitor wanted.
   * @param timeoutMs - How long to wait for a changed screen.
   * @returns The access unit, `null` when nothing changed, or undefined when native cannot give a picture now.
   */
  next(displays: DisplayInfo[], displayId: string, timeoutMs: number): NativeUnit | null | undefined {
    if (this.off) return undefined;
    try {
      const outId = matchOutputs(displays, this.addon.outputs()).get(displayId);
      if (!outId) return undefined; // no output for that monitor: JPEG for it, native is fine for the others
      if (this.shown !== outId) {
        this.addon.open(outId);
        this.shown = outId;
      }
      const f = this.addon.nextFrame(Math.max(0, Math.min(1000, timeoutMs)));
      this.failures = 0;
      if (!f) return null;
      return { data: Buffer.from(f.data), key: f.key, ...(f.codec ? { codec: f.codec } : {}), width: f.width, height: f.height };
    } catch (err) {
      this.shown = undefined;
      return this.fail(err);
    }
  }

  /** The next picture is a keyframe (a phone that joined late or fell behind). */
  keyframe(): void {
    try {
      if (this.shown) this.addon.keyframe();
    } catch (err) {
      this.fail(err);
    }
  }

  /** @param kbps - The bitrate step (docs/REMOTE_CAPTURE.md; same steps as the FFmpeg path). */
  setBitrate(kbps: number): void {
    try {
      this.addon.setBitrate(kbps);
    } catch {
      /* a bitrate that is not taken is not a reason to drop native */
    }
  }

  /** Stops capturing and frees the GPU; the next `next` opens again. */
  close(): void {
    this.shown = undefined;
    try {
      this.addon.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Which capture path the desktop app switched on for this server process (it sets `KESHER_NATIVE_ADDON` only when the
 * addon works). Shown in the chat's remote-control card; the live view still falls back to JPEG per picture.
 *
 * @param env - `process.env`.
 */
export function capturePathLabel(env: Record<string, string | undefined>): "native" | "jpeg" {
  return env.KESHER_NATIVE_ADDON ? "native" : "jpeg";
}
