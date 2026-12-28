/**
 * Pins the elevated disk-scan helper by its SHA-256 before any elevated start. The exe sits in a folder the user's own
 * programs can write in, so a program running as the user could swap it before the Windows prompt; the hash recorded at
 * build time (`<exe>.sha256`, lowercase hex) is compared with the file first, like cpu-temp compares its files.
 * A changed file or a missing or unusable record refuses the start.
 */
import { readFile } from "node:fs/promises";
import { sha256File } from "./cpu-temp.js";

/** The suffix of the record that sits next to the helper. */
export const DISK_SCAN_PIN_SUFFIX = ".sha256";

/** Reads the recorded hash of a helper (lowercase hex), or undefined when there is no usable record. */
export type ReadPin = (exe: string) => Promise<string | undefined>;

/** The default record: the first 64 hex digits in `<exe>.sha256`. */
export const readPinFile: ReadPin = async (exe) => {
  const text = await readFile(exe + DISK_SCAN_PIN_SUFFIX, "utf8").catch(() => "");
  return /^[0-9a-f]{64}(?![0-9a-f])/i.exec(text.trim())?.[0].toLowerCase();
};

/** How the helper is checked (tests replace both). */
export interface PinDeps {
  readPin?: ReadPin;
  hashFile?: (file: string) => Promise<string>;
}

/**
 * Why the helper must not be started elevated, or undefined when its hash matches the record.
 *
 * @param exe - The helper's path.
 * @param deps - Replacements for tests.
 */
export async function diskScanPinProblem(exe: string, deps: PinDeps = {}): Promise<string | undefined> {
  const recorded = await (deps.readPin ?? readPinFile)(exe);
  if (!recorded) return "no SHA-256 is recorded for the disk-scan helper";
  const actual = await (deps.hashFile ?? sha256File)(exe).catch(() => undefined);
  if (!actual) return "the disk-scan helper could not be read";
  return actual.toLowerCase() === recorded ? undefined : "the disk-scan helper does not match its recorded SHA-256";
}

/**
 * Throws when the helper is not the pinned one, so nothing is started.
 *
 * @throws When the record is missing or the hash differs.
 */
export async function assertDiskScanPinned(exe: string, deps: PinDeps = {}): Promise<void> {
  const why = await diskScanPinProblem(exe, deps);
  if (why) throw new Error(`Not started: ${why}.`);
}
