/**
 * The in-app switch for the native remote capture (Settings > Computer > Remote control, "Faster capture
 * (experimental)"): whether it is wanted, whether it can run on this computer, and the automatic drop to JPEG after
 * three failures, with the reason to show. It replaces the environment variable as the way to turn it on, but
 * `KESHER_NATIVE_CAPTURE=1` still forces it on (for tests and for a computer without a screen to click on).
 *
 * The addon is loaded lazily: nothing is read from the disk while the switch is off (docs/REMOTE_CAPTURE.md, "no
 * mandatory dependency": the core stays small, the addon is optional). The status is plain data that the page, the phone,
 * the chat tools and the MCP connector all show the same way. Pure apart from the loader it is given, so it is tested
 * with a fake addon on any platform.
 */
import { NativeLive, loadNativeAddonChecked, probeNativeAddon } from "./native-live.js";

/** The environment variable that forces the switch on. */
export const NATIVE_ENV = "KESHER_NATIVE_CAPTURE";

/**
 * What the switch is doing:
 * - `off`: not wanted (JPEG).
 * - `on`: wanted and in use (GPU H.264; a view native cannot serve still gets JPEG for that picture).
 * - `fallback`: three failures in a row, JPEG until the switch is turned off and on (or "Try again").
 * - `unavailable`: wanted, but there is no addon or no hardware encoder here (JPEG), with the reason.
 */
export type NativeState = "off" | "on" | "fallback" | "unavailable";

/** What the page, the phone and the tools show. */
export interface NativeCaptureStatus {
  /** The saved switch (the setting). */
  enabled: boolean;
  /** The environment variable forces it on whatever the setting says. */
  forcedByEnv: boolean;
  state: NativeState;
  /** Why it is `fallback` or `unavailable` (English, short, no paths). */
  reason?: string;
  /** What the probe found, once it ran: capture API and encoder names. */
  capture?: string;
  encoder?: string;
}

/** What the switch needs from outside. */
export interface NativeSwitchDeps {
  /** The saved setting (`remoteDesktop.nativeCapture`). */
  enabled: () => boolean;
  /** `process.env` (a test gives its own). */
  env: Record<string, string | undefined>;
  /** Node's `require` (a test gives its own). */
  load: (file: string) => unknown;
  /** Failures in a row before native is dropped. */
  limit?: number;
}

/** Holds the one {@link NativeLive} of the server process and the decisions around it. */
export class NativeCaptureSwitch {
  private live: NativeLive | undefined;
  private probe: { capture: string; encoder: string } | undefined;
  /** Why the addon could not be used (kept until {@link reset}, so a missing file is not looked for every picture). */
  private unavailable: string | undefined;

  /** @param d - The setting, the environment and the loader. */
  constructor(private readonly d: NativeSwitchDeps) {}

  /** Whether the owner wants native: the saved setting, or the environment variable. */
  wanted(): boolean {
    return this.forced() || this.d.enabled();
  }

  private forced(): boolean {
    return this.d.env[NATIVE_ENV] === "1";
  }

  /**
   * The live native session to use now, or undefined (off, not available here, or dropped to JPEG). Loads and probes
   * the addon the first time it is wanted; turning the switch off closes it.
   */
  current(): NativeLive | undefined {
    if (!this.wanted()) {
      this.close();
      return undefined;
    }
    const r = this.ensure();
    return "live" in r && r.live.active ? r.live : undefined;
  }

  /**
   * For the measurement: the native session even while the switch is off (a test to decide whether to turn it on), or
   * the reason there is none.
   */
  trial(): { live: NativeLive } | { reason: string } {
    const r = this.ensure();
    if ("reason" in r) return r;
    return r.live.active ? r : { reason: r.live.reason ?? "three failures in a row" };
  }

  /** Loads and probes the addon once (the answer, good or bad, is kept until {@link reset}). */
  private ensure(): { live: NativeLive } | { reason: string } {
    if (this.unavailable) return { reason: this.unavailable };
    if (!this.live) {
      const r = loadNativeAddonChecked(this.d.env.KESHER_NATIVE_ADDON, this.d.load);
      if ("error" in r) return { reason: (this.unavailable = r.error) };
      const p = probeNativeAddon(r.addon);
      if (!p.ok) return { reason: (this.unavailable = p.reason) };
      this.probe = { capture: p.capture, encoder: p.encoder };
      this.live = new NativeLive(r.addon, this.d.limit ?? 3);
    }
    return { live: this.live };
  }

  /** The live session if one was made, without making one (for closing it when a viewer leaves). */
  peek(): NativeLive | undefined {
    return this.live;
  }

  /** The state for the page and the tools. */
  status(): NativeCaptureStatus {
    const enabled = this.d.enabled();
    const forcedByEnv = this.forced();
    const base = { enabled, forcedByEnv };
    if (!this.wanted()) return { ...base, state: "off", ...this.probe };
    this.current();
    if (this.unavailable) return { ...base, state: "unavailable", reason: this.unavailable };
    if (this.live && !this.live.active) return { ...base, state: "fallback", reason: this.live.reason ?? "three failures in a row", ...this.probe };
    return { ...base, state: "on", ...this.probe };
  }

  /** Closes the session and forgets what was learned, so the next use looks again (a new setting, "Try again"). */
  reset(): void {
    this.close();
    this.live = undefined;
    this.unavailable = undefined;
    this.probe = undefined;
  }

  private close(): void {
    this.live?.close();
  }
}

