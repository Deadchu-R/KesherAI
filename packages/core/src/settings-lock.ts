/**
 * The settings file's owner lock on the app's side (docs/KESHERD.md, "The settings file's owner"): everything that
 * writes, moves or removes config.json or its last-good copy does it through here. Until kesherd is chosen once there is
 * no owner record, and the work just runs.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { claimGroup, hasOwnerRecord, thisComputer, type LockProbe } from "./group-lock.js";

/** Longer than the 10 s kesherd takes to let go of the file of an app that ended. */
const PATIENCE_MS = 20_000;

/** Another living process holds the settings file: nothing was done. */
export class SettingsHeld extends Error {
  /** Says why nothing was saved. */
  constructor() {
    super("The settings were not saved: another KesherAI process holds the settings file.");
  }
}

/** How to wait for the holder. */
export interface SettingsLockOptions {
  /** Asks kesherd to give the file up; default: what {@link useSettingsRelease} registered. */
  letGo?: (() => Promise<unknown>) | undefined;
  /** Tests. */
  probe?: LockProbe | undefined;
  /** How often it asks before it gives up. */
  tries?: number;
  /** The pause between. */
  waitMs?: number;
  /** It also gives up after this long. */
  patienceMs?: number;
}

const releases = new Map<string, SettingsLockOptions>();

/**
 * @param file - A config.json.
 * @param options - How its holder is asked to let go from now on; undefined: it is only waited for.
 */
export function useSettingsRelease(file: string, options: SettingsLockOptions | undefined): void {
  if (options) releases.set(file, options);
  else releases.delete(file);
}

/**
 * Runs `run` while no other process writes the settings file.
 *
 * @param file - config.json.
 * @param run - The work on it.
 * @param options - See {@link SettingsLockOptions}.
 * @returns What `run` returns.
 * @throws SettingsHeld when the holder lives and does not let go: `run` was not called.
 */
export async function underSettingsLock<T>(file: string, run: () => Promise<T>, options: SettingsLockOptions = {}): Promise<T> {
  // Never shared: as always.
  if (!hasOwnerRecord(file)) return run();
  const { letGo, probe = thisComputer, tries = 50, waitMs = 300, patienceMs = PATIENCE_MS } = { ...releases.get(file), ...options };
  const until = Date.now() + patienceMs;
  for (let i = 0; ; i++) {
    const claim = claimGroup(file, "app", probe);
    if ("lock" in claim) {
      try {
        return await run();
      } finally {
        claim.lock.release();
      }
    }
    if (i >= tries || Date.now() >= until) throw new SettingsHeld();
    // kesherd answers only after a write of its own has ended.
    await letGo?.();
    await sleep(waitMs);
  }
}
