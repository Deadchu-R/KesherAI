/**
 * The models Codex CLI itself offers, for Settings' picker: the list the CLI keeps in `models_cache.json` under its home
 * folder (CODEX_HOME, else ~/.codex). Only that file is read, never Codex's login (auth.json).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isCodexModel } from "@kesher/shared";

/** One of Codex's models. */
export interface CodexListedModel {
  id: string;
  name: string;
}

/**
 * The models in the text of Codex's `models_cache.json`, without the ones the CLI hides.
 *
 * @param text - The file's text.
 * @returns Them, in the CLI's order; empty when the text is not that file.
 */
export function parseCodexModels(text: string): CodexListedModel[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (raw as { models?: unknown } | null)?.models;
  if (!Array.isArray(list)) return [];
  return list.flatMap((m: unknown) => {
    const x = (m ?? {}) as { slug?: unknown; display_name?: unknown; visibility?: unknown };
    if (typeof x.slug !== "string" || !isCodexModel(x.slug) || (x.visibility !== undefined && x.visibility !== "list")) return [];
    return [{ id: x.slug, name: typeof x.display_name === "string" && x.display_name ? x.display_name : x.slug }];
  });
}

/**
 * Codex's models on this computer.
 *
 * @param env - The environment (CODEX_HOME).
 * @param home - The user's home folder.
 * @returns Them; empty when Codex has not saved a list.
 */
export async function codexListedModels(env: NodeJS.ProcessEnv, home: string): Promise<CodexListedModel[]> {
  return parseCodexModels(await readFile(join(env.CODEX_HOME || join(home, ".codex"), "models_cache.json"), "utf8").catch(() => ""));
}
