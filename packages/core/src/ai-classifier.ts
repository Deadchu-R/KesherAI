/**
 * AI classifier for unrecognized large folders: builds an anonymized profile (path pattern, extension shares, age
 * shares) with {@link folderProfile} from disk-explain.ts and asks the model for an owner label and safety tier with
 * {@link explainFolder}. Nothing private leaves the walk: only the folder name, a pattern of its parents (home as `~`,
 * user name / e-mail / id-like pieces replaced), the share of bytes per extension and how old the files are.
 *
 * This module is the integration point for callers (big-folders.ts, the disk manager UI) that want to label a folder
 * without re-implementing anonymization or the model call. The heavy lifting stays in disk-explain.ts so there is one
 * source of truth for what the model may see.
 */
import type { AskJson } from "./tool-router.js";
import type { DiskEnv } from "./disk-rules.js";
import { explainFolder, folderProfile, type FolderExplanation, type FolderProfile } from "./disk-explain.js";

/** What the classifier returns for one folder. */
export interface AiFolderLabel {
  /** The anonymized profile that was sent to the model (for debugging / caching). */
  profile: FolderProfile;
  /** The model's answer: owner, safety tier, reason and confidence. */
  explanation: FolderExplanation;
}

/**
 * Labels one folder with an AI-generated owner and safety tier, sending only anonymized metadata to the model.
 *
 * @param path - The folder to classify.
 * @param ask - The model's JSON call (from tool-router.ts).
 * @param e - The places of this computer (for anonymizing the path).
 * @param lang - Language of the `reason` field (`he` or `en`).
 * @param signal - Stops the model call.
 * @param o - Limits forwarded to {@link folderProfile} (time, entries, clock).
 */
export async function classifyFolder(
  path: string,
  ask: AskJson,
  e: Pick<DiskEnv, "home" | "plat">,
  lang: "he" | "en",
  signal: AbortSignal,
  o: { maxEntries?: number; maxMs?: number; now?: number } = {},
): Promise<AiFolderLabel> {
  const profile = await folderProfile(path, e, o);
  const explanation = await explainFolder(ask, profile, lang, signal);
  return { profile, explanation };
}