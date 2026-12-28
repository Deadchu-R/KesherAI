/**
 * PC Health's disk manager, part 7: "What is this folder?" for a big folder no rule knows (WORK_LIST "AI unknown-folder
 * explainer"; research docs/research/gemini/gemini-2026-12-01-kesherai-pc-health-a-full-disk.md, plan step 4).
 *
 * The model never sees file contents or the full path. It gets only:
 * - the folder's name and a pattern of its parents (the home folder as `~`, the user name, e-mail-like and id-like
 *   pieces replaced, at most the last three parents);
 * - the share of bytes per file extension (top 8);
 * - how old the files are (share of bytes changed within a week, a month, a year, or before).
 * It answers who probably made the folder and one of `safe_cache` / `rebuildable_dev` / `user_data` / `unknown`.
 *
 * The answer is advice only: it never changes a rule, the never-delete guard or what a tap does (a folder without a
 * rule is still removed only by the person's choice, with confirmation and the 7-day undo).
 */
import { lstat, readdir } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { AskJson } from "./tool-router.js";
import type { DiskEnv } from "./disk-rules.js";

/** What is sent to the model about one folder. Nothing else leaves the walk. */
export interface FolderProfile {
  name: string;
  /** The folders above it, for example `~/AppData/Local` or `C:/ProgramData` (always `/`). */
  parent: string;
  bytes: number;
  files: number;
  /** Share of bytes by extension, largest first (`""` = no extension). */
  exts: Array<{ ext: string; share: number }>;
  /** Share of bytes by last change: within 7 days, 30 days, 365 days, older. */
  age: { week: number; month: number; year: number; older: number };
  /** The walk hit its limit (the numbers are a sample). */
  sampled: boolean;
}

/** The model's answer. */
export interface FolderExplanation {
  /** The program or tool that probably made it ("Unknown" when unsure). */
  owner: string;
  category: "safe_cache" | "rebuildable_dev" | "user_data" | "unknown";
  /** One short sentence, in the asked language. */
  reason: string;
  /** 0 to 1. */
  confidence: number;
}

const EMAIL = /[^\s@/\\]+@[^\s@/\\]+\.[a-z]{2,}/gi;
/** Long hex runs, GUIDs and SIDs: they can identify a person or a machine. */
const ID_LIKE = /^(\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?|[0-9a-f]{16,}|S-1-[\d-]+)$/i;

/**
 * One path piece made safe to send: the user name, e-mail-like and id-like text replaced.
 *
 * @param seg - A folder name.
 * @param user - The Windows/OS user name (the home folder's last piece).
 */
export function anonSegment(seg: string, user: string): string {
  if (user && seg.toLowerCase() === user.toLowerCase()) return "<user>";
  if (ID_LIKE.test(seg)) return "<id>";
  let out = seg.replace(EMAIL, "<email>");
  if (user && user.length >= 3) out = out.replace(new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "<user>");
  return out.slice(0, 80);
}

/**
 * The folder's name and the pattern of its parents as the model may see them.
 *
 * @param path - The full path.
 * @param e - The places of this computer.
 */
export function anonPath(path: string, e: Pick<DiskEnv, "home" | "plat">): { name: string; parent: string } {
  const sep = /[\\/]+/;
  const home = e.home.replace(/[\\/]+$/, "");
  const user = basename(home.replace(/\\/g, "/"));
  const caseless = e.plat === "win32";
  const inHome = home && (caseless ? path.toLowerCase().startsWith(home.toLowerCase()) : path.startsWith(home)) && /^([\\/]|$)/.test(path.slice(home.length));
  const rest = (inHome ? path.slice(home.length) : path).split(sep).filter(Boolean);
  const name = anonSegment(rest.pop() ?? "", user);
  const head = inHome ? "~" : (rest.length && /^[a-z]:$/i.test(rest[0]!) ? rest.shift()!.toUpperCase() : "");
  const parents = rest.map((s) => anonSegment(s, user));
  const shown = parents.length > 3 ? ["…", ...parents.slice(-3)] : parents;
  return { name, parent: head ? [head, ...shown].join("/") : `/${shown.join("/")}` };
}

/**
 * Walks one folder for its profile (names, sizes and times only).
 *
 * @param path - The folder.
 * @param e - The places of this computer.
 * @param o.maxEntries - Stop after this many entries (default 30 000).
 * @param o.maxMs - Time limit (default 15 s).
 * @param o.now - The time now (ms).
 */
export async function folderProfile(path: string, e: Pick<DiskEnv, "home" | "plat">, o: { maxEntries?: number; maxMs?: number; now?: number } = {}): Promise<FolderProfile> {
  const now = o.now ?? Date.now();
  const deadline = Date.now() + (o.maxMs ?? 15_000);
  const maxEntries = o.maxEntries ?? 30_000;
  const exts = new Map<string, number>();
  const age = { week: 0, month: 0, year: 0, older: 0 };
  let bytes = 0;
  let files = 0;
  let seen = 0;
  let sampled = false;
  const stack = [path];
  while (stack.length) {
    if (seen >= maxEntries || Date.now() > deadline) {
      sampled = true;
      break;
    }
    const dir = stack.pop()!;
    for (const ent of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      seen++;
      const p = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        stack.push(p);
        continue;
      }
      if (!ent.isFile()) continue;
      const st = await lstat(p).catch(() => undefined);
      if (!st) continue;
      files++;
      bytes += st.size;
      // Extensions only as short plain tokens (a long or odd "extension" is a name, which could say something personal).
      const x = extname(ent.name).slice(1).toLowerCase();
      const ext = /^[a-z0-9_-]{1,10}$/.test(x) ? x : x ? "other" : "";
      exts.set(ext, (exts.get(ext) ?? 0) + st.size);
      const days = (now - st.mtimeMs) / 86_400_000;
      age[days <= 7 ? "week" : days <= 30 ? "month" : days <= 365 ? "year" : "older"] += st.size;
    }
  }
  const share = (b: number) => (bytes > 0 ? Math.round((b / bytes) * 100) / 100 : 0);
  const { name, parent } = anonPath(path, e);
  return {
    name,
    parent,
    bytes,
    files,
    exts: [...exts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([ext, b]) => ({ ext, share: share(b) })),
    age: { week: share(age.week), month: share(age.month), year: share(age.year), older: share(age.older) },
    sampled,
  };
}

/** The answer's JSON schema (for models that take one). */
export const EXPLAIN_SCHEMA = {
  type: "object",
  properties: {
    owner: { type: "string" },
    category: { type: "string", enum: ["safe_cache", "rebuildable_dev", "user_data", "unknown"] },
    reason: { type: "string" },
    confidence: { type: "number" },
  },
  required: ["owner", "category", "reason", "confidence"],
} as const;

/**
 * Reads the model's answer, strictly: anything off becomes `unknown`.
 *
 * @param text - The model's reply (JSON, maybe inside a code fence).
 */
export function parseExplanation(text: string): FolderExplanation {
  const fallback: FolderExplanation = { owner: "Unknown", category: "unknown", reason: "", confidence: 0 };
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return fallback;
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const cats = EXPLAIN_SCHEMA.properties.category.enum as readonly string[];
    const category = cats.includes(String(j.category)) ? (String(j.category) as FolderExplanation["category"]) : "unknown";
    const confidence = typeof j.confidence === "number" && Number.isFinite(j.confidence) ? Math.min(1, Math.max(0, j.confidence)) : 0;
    return { owner: String(j.owner ?? "Unknown").slice(0, 80) || "Unknown", category, reason: String(j.reason ?? "").slice(0, 300), confidence };
  } catch {
    return fallback;
  }
}

/**
 * Asks the model about one folder.
 *
 * @param ask - The model's JSON call.
 * @param p - The folder's profile (all that is sent).
 * @param lang - The language of `reason`.
 * @param signal - Stops the call.
 */
export async function explainFolder(ask: AskJson, p: FolderProfile, lang: "he" | "en", signal: AbortSignal): Promise<FolderExplanation> {
  const system =
    "You identify which program or tool made a folder on a computer's disk, from its name, a pattern of its parent folders, the share of bytes per file extension and how old the files are. You never see the files. " +
    "Answer JSON only: owner (the program, or \"Unknown\"), category: safe_cache (a cache or temp the program makes again by itself), rebuildable_dev (build output or downloaded dependencies a tool can make again), user_data (the person's own files or settings, or anything you are not sure is safe), or unknown; reason (one short sentence" +
    (lang === "he" ? ", in Hebrew" : "") +
    "); confidence 0 to 1. When unsure, say user_data or unknown, never safe_cache.";
  return parseExplanation(await ask(system, JSON.stringify(p), EXPLAIN_SCHEMA as unknown as Record<string, unknown>, signal));
}

