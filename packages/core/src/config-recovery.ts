import { chmod, mkdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { writeFileSafe } from "./replace-file.js";
import { isRecord, readJsonOr } from "./safe-json.js";
import { underSettingsLock } from "./settings-lock.js";

/**
 * The settings file's last-good copy and what happens when the file is found damaged at start (a power cut left a
 * user with a `config.json` full of zeros and an app that did not start).
 *
 * The copy is `<data>/last-good/config.json`: it holds the same keys, so it has the same name (what protects
 * `config.json` by name protects it too) and the same owner-only permissions.
 */

/** Folder of the last-good copy, inside the data folder. */
export const LAST_GOOD_DIR = "last-good";
const NOTE_FILE = "config-recovery.json";

/** What the owner is told after a damaged or missing settings file. */
export interface ConfigRecovery {
  at: string;
  /** "restored": the last good copy is in use. "defaults": there was none, the settings are new. */
  outcome: "restored" | "defaults";
  /** What was wrong with the file. */
  why: "missing" | "empty" | "damaged";
  /** Where the damaged file was moved to (absent when there was no file). */
  kept?: string;
}

/**
 * @param configFile - The settings file.
 * @returns Where its last-good copy is.
 */
export function lastGoodConfig(configFile: string): string {
  return join(dirname(configFile), LAST_GOOD_DIR, basename(configFile));
}

/**
 * Saves the last-good copy. Call only with a text that is a whole, accepted settings file.
 *
 * @param configFile - The settings file.
 * @param text - Its content.
 */
export async function keepLastGood(configFile: string, text: string): Promise<void> {
  const copy = lastGoodConfig(configFile);
  if ((await readFile(copy, "utf8").catch(() => undefined)) === text) return;
  await mkdir(dirname(copy), { recursive: true, mode: 0o700 });
  await writeFileSafe(copy, text, { mode: 0o600 });
}

/** A settings file as found on disk. */
type Found = { state: "good"; text: string; value: Record<string, unknown> } | { state: ConfigRecovery["why"] };

async function look(file: string): Promise<Found> {
  let text: string;
  for (let i = 0; ; i++) {
    try {
      text = await readFile(file, "utf8");
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (code === "ENOENT") return { state: "missing" };
      // Held by a scanner, or not ours to read: the file may be fine, so it is never replaced.
      if (["EBUSY", "EPERM", "EACCES", "EMFILE"].includes(code)) {
        if (i >= 10) throw e;
        await new Promise((ok) => setTimeout(ok, 50 * (i + 1)));
        continue;
      }
      return { state: "damaged" };
    }
  }
  if (!text.replace(/\0/g, "").trim()) return { state: "empty" };
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isRecord(value) ? { state: "good", text, value } : { state: "damaged" };
  } catch {
    return { state: "damaged" };
  }
}

/** Moves a damaged file to `<data>/damaged/<time>/`, keeping its name; nothing is deleted. */
async function moveAside(file: string, folder: string): Promise<string> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const to = join(folder, basename(file));
  await rename(file, to);
  await chmod(to, 0o600).catch(() => undefined);
  return to;
}

/**
 * Reads the settings file. A damaged one is moved aside and the last good copy put back; a missing one is put back
 * from the copy. Either is noted for the owner ({@link readRecovery}). Files are moved only under the settings file's
 * owner lock (settings-lock.ts).
 *
 * @param configFile - The settings file.
 * @returns The stored settings, or undefined when there are none to use (a first run, or nothing good is left).
 * @throws Error when the file cannot be read for a reason that says nothing about its content, or cannot be moved.
 */
export async function readStoredConfig(configFile: string): Promise<Record<string, unknown> | undefined> {
  const found = await look(configFile);
  if (found.state === "good") return found.value;
  return underSettingsLock(configFile, () => repair(configFile));
}

/** {@link readStoredConfig} for a file that was not whole: looked at again, as its holder may have just written it. */
async function repair(configFile: string): Promise<Record<string, unknown> | undefined> {
  const main = await look(configFile);
  if (main.state === "good") return main.value;
  const copy = await look(lastGoodConfig(configFile));
  if (main.state === "missing" && copy.state === "missing") return undefined;
  const root = dirname(configFile);
  const at = new Date().toISOString();
  const aside = join(root, "damaged", at.replace(/[:.]/g, "-"));
  const note: ConfigRecovery = {
    at,
    outcome: copy.state === "good" ? "restored" : "defaults",
    why: main.state,
    ...(main.state === "missing" ? {} : { kept: join(aside, basename(configFile)) }),
  };
  // Noted before anything moves, so a second power cut in the middle still tells the owner.
  await writeFileSafe(join(root, NOTE_FILE), JSON.stringify(note), { mode: 0o600 });
  if (main.state !== "missing") await moveAside(configFile, aside);
  if (copy.state === "good") {
    await writeFileSafe(configFile, copy.text, { mode: 0o600 });
    return copy.value;
  }
  if (copy.state !== "missing") await moveAside(lastGoodConfig(configFile), join(aside, LAST_GOOD_DIR));
  return undefined;
}

const isRecovery = (v: unknown): v is ConfigRecovery => isRecord(v) && typeof v.at === "string" && (v.outcome === "restored" || v.outcome === "defaults");

/**
 * @param root - The data folder.
 * @returns What happened to the settings, until the owner has seen it.
 */
export function readRecovery(root: string): Promise<ConfigRecovery | null> {
  return readJsonOr<ConfigRecovery | null>(join(root, NOTE_FILE), null, isRecovery);
}

/**
 * The owner has seen the note.
 *
 * @param root - The data folder.
 */
export async function dismissRecovery(root: string): Promise<void> {
  await rm(join(root, NOTE_FILE), { force: true });
}
