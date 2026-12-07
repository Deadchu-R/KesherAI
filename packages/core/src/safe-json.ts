import { readFile, writeFile } from "node:fs/promises";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/**
 * Reads a JSON state file the app wrote itself. A file that is missing, empty (a full drive leaves a 0-byte file),
 * cut off or of the wrong shape gives `fallback` instead of an exception: a damaged note must never break a page.
 *
 * @param file - Absolute path of the JSON file.
 * @param fallback - What to return when the file cannot be used.
 * @param valid - Checks the parsed value's shape; a value that fails is replaced by `fallback`.
 */
export async function readJsonOr<T>(file: string, fallback: T, valid: (v: unknown) => v is T): Promise<T> {
  try {
    const v: unknown = JSON.parse(await readFile(file, "utf8"));
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Writes a JSON file beside itself first and then swaps it in, so a crash or a full drive in the middle of the
 * write leaves the old file whole instead of an empty or cut-off one.
 *
 * @param file - Absolute path of the JSON file.
 * @param value - Anything `JSON.stringify` accepts.
 */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = uniqueTmp(file);
  await writeFile(tmp, JSON.stringify(value), "utf8");
  await replaceFile(tmp, file);
}

/** True for a plain object (not null, not an array). */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
