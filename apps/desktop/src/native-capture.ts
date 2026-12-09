/**
 * Where the optional native capture addon (native/remote-capture, a Rust napi-rs addon with the platform's own capture
 * and a hardware H.264 encoder) lives. This file only names the file; it does not load it. The server process decides
 * (packages/core/src/native-capture-switch.ts): the addon is loaded, probed and guarded there, only when the owner
 * switched it on in Settings > Computer > Remote control (or `KESHER_NATIVE_CAPTURE=1`), and JPEG from Electron's
 * capture (displays.ts) stays the default and the fallback at every step.
 *
 * Plan, measurements and why: docs/REMOTE_CAPTURE.md.
 */
import { join } from "node:path";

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
