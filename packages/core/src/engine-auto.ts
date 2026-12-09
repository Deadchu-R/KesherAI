/**
 * Quiet engine install: the llama.cpp build for this computer's graphics card (NVIDIA, AMD or Intel; the processor
 * when there is none) is fetched in the background on its own, so a new user never has to press an install button.
 * Which build is picked is `enginePlatform` + `LlamaEngine.install`; this file only decides WHEN to start it.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_MODEL_KEEP_FREE_GB } from "@kesher/shared";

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

/** What the quiet model download looks at. */
export interface AutoModelState {
  /** The user's consent (Settings, `engines.autoModelGb`): the biggest download, in GB, KesherAI may start without a tap. Unset or 0: ask first. */
  consentGb: number | undefined;
  /** Whether a chat model is already active. */
  hasChatModel: boolean;
  /** Whether the engine program is installed (the model needs it to run). */
  engineInstalled: boolean;
  /** Whether the engine is installing, downloading or loading now. */
  busy: boolean;
  /** Whether an automatic download already failed in this run. */
  failedBefore: boolean;
  /** Size of the picked starter model, in GB. */
  modelGb: number;
  /** Free disk space where models go, in GB (unknown: undefined, then nothing starts). */
  freeGb: number | undefined;
  /** Whether a game is running: the download also loads the model, and no local model runs during a game. */
  gameRunning?: boolean;
}

/** Disk space that must stay free after the download, in GB. */
const KEEP_FREE_GB = AUTO_MODEL_KEEP_FREE_GB;

/**
 * Whether the starter model for this hardware should be downloaded now without a tap: the user consented to a size
 * that covers it, there is no chat model yet, the engine is there and idle, the disk keeps room to spare, and an
 * earlier try in this run did not fail. Without consent nothing starts: the welcome and the Models card ask first.
 *
 * @param s - The state to decide on.
 * @returns True when the quiet model download should start.
 */
export function autoModelDue(s: AutoModelState): boolean {
  const consent = s.consentGb ?? 0;
  if (consent <= 0 || s.hasChatModel || !s.engineInstalled || s.busy || s.failedBefore || s.gameRunning) return false;
  if (s.freeGb === undefined || s.freeGb < s.modelGb + KEEP_FREE_GB) return false;
  return s.modelGb <= consent;
}
