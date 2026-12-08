/**
 * Quiet engine install: the llama.cpp build for this computer's graphics card (NVIDIA, AMD or Intel; the processor
 * when there is none) is fetched in the background on its own, so a new user never has to press an install button.
 * Which build is picked is `enginePlatform` + `LlamaEngine.install`; this file only decides WHEN to start it.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The marker `llamaBuild` carries while the CPU build that ships inside the installer is the one in use. */
export const BUNDLED_BUILD = "Bundled, CPU";

/** The CPU engine that ships inside the installer (`<resources>/llama-cpu/`), or `undefined` when this install has none. */
export interface BundledEngine {
  /** The `llama-server` program. */
  binaryPath: string;
  /** Its llama.cpp build tag, e.g. `b12110`. */
  version: string;
}

/**
 * Finds the CPU llama.cpp build that came with the installer, so chat works at once, before any download ends.
 * The installer folder holds the unpacked release plus a `VERSION` file with its tag; a missing or odd tag means
 * "not bundled" (never a guess).
 *
 * @param resources - Electron's resources folder (`process.resourcesPath`); none in a dev run.
 * @param platform - `process.platform`.
 * @param exists - File check (replaced in tests).
 * @param read - Reads a small text file, `undefined` when absent (replaced in tests).
 * @returns The bundled engine, if the installer has one.
 */
export function findBundledEngine(
  resources: string | undefined,
  platform: string = process.platform,
  exists: (p: string) => boolean = existsSync,
  read: (p: string) => string | undefined = (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } },
): BundledEngine | undefined {
  if (!resources) return undefined;
  const dir = join(resources, "llama-cpu");
  const binaryPath = join(dir, platform === "win32" ? "llama-server.exe" : "llama-server");
  if (!exists(binaryPath)) return undefined;
  const version = /^b\d{1,7}$/.exec((read(join(dir, "VERSION")) ?? "").trim())?.[0];
  return version ? { binaryPath, version } : undefined;
}

/**
 * Whether the bundled CPU build should now be replaced by the build for the graphics card: it is the one in use,
 * and this computer has a card that a download can use.
 *
 * @param build - `config.engines.llamaBuild`.
 * @param gpu - Whether an NVIDIA card or Vulkan is available (`PlatformInfo`).
 * @returns True when the card's build should be fetched in the background.
 */
export function bundledUpgradeDue(build: string | undefined, gpu: boolean): boolean {
  return build === BUNDLED_BUILD && gpu;
}

/** What the decision looks at. */
export interface AutoEngineState {
  /** Whether a llama-server binary is installed. */
  installed: boolean;
  /** The user's switch (Settings, `engines.autoInstall`); unset means on. */
  autoInstall: boolean | undefined;
  /** Whether the engine is installing, downloading or loading now. */
  busy: boolean;
  /** Whether an install already failed in this run (do not hammer the network; the user can still start it by hand). */
  failedBefore: boolean;
}

/**
 * Whether the engine should be installed now without asking: it is missing, the user did not switch the habit off,
 * nothing else is running on the engine, and an earlier try in this run did not fail.
 *
 * @param s - The state to decide on.
 * @returns True when the quiet install should start.
 */
export function autoEngineDue(s: AutoEngineState): boolean {
  return !s.installed && s.autoInstall !== false && !s.busy && !s.failedBefore;
}
