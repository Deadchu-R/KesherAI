/**
 * PC Health's disk manager, part 4: the AI classifier for the folders no rule knows.
 *
 * A big folder that no rule in disk-rules.ts matched gets an owner label and a safety tier from the local model. Only
 * anonymised metadata is ever sent: the folder's name is hashed, the path is reduced to its shape (depth, the kinds of
 * the parent segments), and the payload is the extension histogram plus the age spread — never a file name, never a
 * file's content, never a full path. The model answers a small fixed JSON (see {@link CLASSIFY_SCHEMA}); anything else
 * falls back to `user_data` / `check`.
 */

import { createHash } from "node:crypto";
import { askJson } from "./ask-json.js";
import type { AskJson } from "./tool-router.js";
import type { DiskEnv, DiskRisk } from "./disk-rules.js";
import type { IndexNode } from "./disk-index.js";

/** Safety tiers the model may answer with (the WORK_LIST's safe_cache / rebuildable_dev / user_data). */
export type FolderTier = "safe_cache" | "rebuildable_dev" | "user_data";

/** What the model says about one unknown folder. */
export interface FolderVerdict {
  /** Whose data it looks like: a program, a game, a dev tool, the user's own… */
  owner: string;
  tier: FolderTier;
  /** One short line, Hebrew and English. */
  he: string;
  en: string;
  /** The folder's risk for the fix flow: caches are `safe`, user data is `never`-to-delete-by-default (`check`). */
  risk: DiskRisk;
}

/** The JSON the model must answer (kept tiny; the engine pins it to the small slot). */
export const CLASSIFY_SCHEMA = {
  type: "object",
  properties: {
    owner: { type: "string", description: "One or two words: whose data this folder looks like (a program, a game, a build cache, the user's documents…)" },
    tier: { type: "string", enum: ["safe_cache", "rebuildable_dev", "user_data"] },
    he: { type: "string", description: "One short Hebrew sentence: what this folder is and whether it can be cleaned" },
    en: { type: "string", description: "One short English sentence, same meaning" },
  },
  required: ["owner", "tier", "he", "en"],
  additionalProperties: false,
} as const;

/** Never sent to the model: a folder name or segment is replaced by its short hash. */
export const anonymizeSegment = (s: string): string => `h${createHash("sha256").update(s.toLowerCase()).digest("hex").slice(0, 8)}`;

/** The path shape sent instead of the path: depth and one anonymised segment per level. */
export const pathShape = (path: string, e: DiskEnv): string => {
  const s = e.plat === "win32" ? "\\" : "/";
  return path.split(s).filter(Boolean).map(anonymizeSegment).join("/");
};

/** One unknown big folder's anonymised metadata. Nothing here contains a real name or content. */
export interface UnknownFolderMeta {
  /** `pathShape` of the folder. */
  pathShape: string;
  /** Bytes in it, all levels. */
  bytes: number;
  /** Files in it, all levels. */
  files: number;
  /** Top extensions by bytes, `ext: share 0..1`, at most 8 — extensions only, never names. */
  exts: string[];
  /** Age spread of the large files kept in the index: `min-max days`. */
  ageDays: string;
  /** How deep the folder is. */
  depth: number;
}

/**
 * Builds the anonymised metadata of one folder from the index. Only extensions and sizes are read out of it; names
 * stay on this computer.
 *
 * @param node - The folder's index node.
 * @param path - Its full path (anonymised by {@link pathShape}).
 * @param e - The places of this computer (path style).
 * @param now - The time now (ms), for the ages.
 */
export function unknownFolderMeta(node: IndexNode, path: string, e: DiskEnv, now = Date.now()): UnknownFolderMeta {
  const extBytes = new Map<string, number>();
  const ages: number[] = [];
  const walk = (n: IndexNode) => {
    for (const f of n.f ?? []) {
      const dot = f.n.lastIndexOf(".");
      const ext = (dot > 0 ? f.n.slice(dot + 1) : "(none)").toLowerCase();
      extBytes.set(ext, (extBytes.get(ext) ?? 0) + f.b);
      ages.push((now - f.m) / 86_400_000);
    }
    for (const k of n.k ?? []) walk(k);
  };
  walk(node);
  const exts = [...extBytes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([ext, b]) => `${ext}: ${(b / Math.max(node.b, 1)).toFixed(2)}`);
  const ageDays = ages.length ? `${Math.min(...ages).toFixed(0)}-${Math.max(...ages).toFixed(0)}` : "unknown";
  const depth = path.split(e.plat === "win32" ? "\\" : "/").filter(Boolean).length;
  return { pathShape: pathShape(path, e), bytes: node.b, files: node.c, exts, ageDays, depth };
}

/** The fallback when no model answers: the safe assumption about an unknown big folder. */
export const FALLBACK_VERDICT: FolderVerdict = {
  owner: "unknown",
  tier: "user_data",
  he: "תיקייה גדולה שלאtable-set מוכרת. Tiger naciones: probably user data — treat as `check`, never auto-delete",
  en: "A big folder no rule knows. Probably user data — treat as `check`, never auto-delete",
  risk: "check",
};

const tierRisk: Record<FolderTier, DiskRisk> = { safe_cache: "safe", rebuildable_dev: "check", user_data: "check" };

/**
 * Asks the local model what one unknown big folder is. The prompt carries only {@link UnknownFolderMeta}.
 *
 * @param ask - The small-model call (see {@link engineAsk}); when absent, the fallback answers at once.
 * @param meta - The anonymised metadata.
 * @param signal - Stops the call.
 * @returns The verdict; `FALLBACK_VERDICT` when there is no model or the answer does not fit the schema.
 */
export async function classifyUnknownFolder(ask: AskJson | undefined, meta: UnknownFolderMeta, signal: AbortSignal): Promise<FolderVerdict> {
  if (!ask) return FALLBACK_VERDICT;
  const system = "You classify one large folder on a user's disk from anonymised metadata only (a hashed path shape, size, extension histogram, age spread). Never ask for or guess file names or contents. Answer the JSON only.";
  const user = JSON.stringify(meta);
  const v = await askJson(ask, system, user, CLASSIFY_SCHEMA as unknown as Record<string, unknown>, signal,
    (x) => typeof x === "object" && x !== null && typeof (x as { tier?: unknown }).tier === "string" && ["safe_cache", "rebuildable_dev", "user_data"].includes((x as { tier: string }).tier)) as { owner?: unknown; tier?: unknown; he?: unknown; en?: unknown } | undefined;
  if (!v) return FALLBACK_VERDICT;
  const tier = v.tier as FolderTier;
  return {
    owner: String(v.owner ?? "unknown").slice(0, 60),
    tier,
    he: String(v.he ?? FALLBACK_VERDICT.he).slice(0, 200),
    en: String(v.en ?? FALLBACK_VERDICT.en).slice(0, 200),
    risk: tierRisk[tier],
  };
}
