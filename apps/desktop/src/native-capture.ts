/**
 * The guarded, optional native capture path for remote control: a Rust napi-rs addon (native/remote-capture) with the
 * platform's own capture and a hardware H.264 encoder. JPEG pictures from Electron's capture (displays.ts) stay the
 * default and the fallback at every step: the addon is used only when switched on, present in the app's own
 * resources, of the right API version and reporting a working backend; any error after that falls back to JPEG.
 *
 * Plan, measurements and why: docs/REMOTE_CAPTURE.md. Language and weight: the capture and encoder are native (Rust,
 * no copy of the picture through JS); this file only decides and guards.
 */
import { join } from "node:path";

/** The addon API version this app speaks (the Rust side's `API_VERSION`). */
export const NATIVE_API_VERSION = 1;

/** The switch: experimental, off unless the environment says `KESHER_NATIVE_CAPTURE=1`. */
export const NATIVE_SWITCH = "KESHER_NATIVE_CAPTURE";

/** What the addon exports (the skeleton has these two; capture and encode come next). */
export interface NativeCaptureAddon {
  apiVersion(): number;
  /** JSON: `{ ok: true, capture, encoder }` or `{ ok: false, reason }`. */
  probe(): string;
}

/** Which path remote control uses, and why. */
export type CapturePath = { path: "native"; capture: string; encoder: string } | { path: "jpeg"; reason: string };

/**
 * Where the addon must be: only inside the app's own resources (never a path from the config, the network or the
 * environment, so nothing else can be loaded into the app).
 *
 * @param resourcesPath - Electron's `process.resourcesPath`.
 * @param platform - `process.platform`.
 * @param arch - `process.arch`.
 */
export function addonFile(resourcesPath: string, platform: string, arch: string): string {
  return join(resourcesPath, "native", `kesher-remote-capture-${platform}-${arch}.node`);
}

/**
 * Loads the addon, or says why not. Never throws.
 *
 * @param file - From {@link addonFile}.
 * @param exists - Whether a file is there.
 * @param load - Node's `require` (a test gives its own).
 */
export function loadAddon(file: string, exists: (f: string) => boolean, load: (f: string) => unknown): NativeCaptureAddon | { error: string } {
  if (!exists(file)) return { error: "the native addon is not installed" };
  try {
    const m = load(file) as Partial<NativeCaptureAddon> | undefined;
    if (!m || typeof m.apiVersion !== "function" || typeof m.probe !== "function") return { error: "the native addon is not KesherAI's" };
    const v = m.apiVersion();
    if (v !== NATIVE_API_VERSION) return { error: `the native addon speaks version ${v}, the app ${NATIVE_API_VERSION}` };
    return m as NativeCaptureAddon;
  } catch (err) {
    return { error: `the native addon did not load (${(err as Error).message.slice(0, 120)})` };
  }
}

/**
 * Picks the path: native only when switched on, loaded and its probe finds a backend; otherwise JPEG with the reason
 * (kept in the log so the owner can see why).
 *
 * @param enabled - The switch ({@link NATIVE_SWITCH}).
 * @param addon - From {@link loadAddon}, or undefined when it was not tried.
 */
export function pickCapturePath(enabled: boolean, addon: NativeCaptureAddon | { error: string } | undefined): CapturePath {
  if (!enabled) return { path: "jpeg", reason: "native capture is off" };
  if (!addon) return { path: "jpeg", reason: "the native addon was not loaded" };
  if ("error" in addon) return { path: "jpeg", reason: addon.error };
  try {
    const p = JSON.parse(addon.probe()) as { ok?: unknown; capture?: unknown; encoder?: unknown; reason?: unknown };
    if (p.ok === true && typeof p.capture === "string" && typeof p.encoder === "string") return { path: "native", capture: p.capture, encoder: p.encoder };
    return { path: "jpeg", reason: typeof p.reason === "string" ? p.reason.slice(0, 120) : "no native backend" };
  } catch {
    return { path: "jpeg", reason: "the native probe failed" };
  }
}

/**
 * Runs the native path with JPEG as the fallback: a failure gives that call the JPEG result; after `limit` failures
 * in a row the native path is dropped for good (until the app restarts), so a broken driver costs a few frames, not
 * a session.
 */
export class FallbackGuard {
  private failures = 0;
  private off = false;
  /** Why the native path was dropped, once it was. */
  reason: string | undefined;

  /** @param limit - Failures in a row before native is dropped. */
  constructor(private readonly limit = 3) {}

  /** Whether the native path is still in use. */
  get native(): boolean {
    return !this.off;
  }

  /**
   * One call: native while it is in use, else (or when it throws) JPEG.
   *
   * @param native - The native call.
   * @param jpeg - The JPEG call (its errors are the caller's).
   */
  async run<T>(native: () => Promise<T>, jpeg: () => Promise<T>): Promise<T> {
    if (this.off) return jpeg();
    try {
      const out = await native();
      this.failures = 0;
      return out;
    } catch (err) {
      if (++this.failures >= this.limit) {
        this.off = true;
        this.reason = (err as Error).message.slice(0, 120);
      }
      return jpeg();
    }
  }
}
