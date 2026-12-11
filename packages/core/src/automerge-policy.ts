/**
 * The repository's own auto-merge policy, `.kesher/automerge.yml` (task r-20261205-66). It lives in git, so a change
 * to it is reviewed like code, and it can only make the autonomy loop stricter than Settings › Code autonomy: the
 * smaller file and line limits win, its allowed paths narrow the inbox's (a change must fit both), its forbidden paths
 * add to them. A pull request that touches `.kesher/` itself never merges by itself (autonomy.ts OWNER_REVIEW_PATH).
 *
 * ```yaml
 * # .kesher/automerge.yml
 * version: 1
 * max_files: 5        # default 5
 * max_lines: 150      # added + removed, default 150
 * allowed_paths:      # gitignore-style patterns; empty or missing: anywhere the inbox allows
 *   - apps/web/src/
 *   - docs/
 * forbidden_paths: [packages/core/src/routes/, "*.lock"]
 * ```
 *
 * The file is read from the base branch (never from the pull request's own branch, which could loosen it) by a small
 * parser for exactly this shape (no YAML dependency in the core). A file that is there but cannot be read fails
 * closed: auto-merge stops until it is fixed, and the reason shows on the Code page and in the chat's autonomy card.
 */
import type { AutomergePolicyView, AutonomySettings } from "@kesher/shared";
import { checkPaths } from "./inbox-policy.js";

/** Where the policy lives in the repository. */
export const AUTOMERGE_POLICY_FILE = ".kesher/automerge.yml";

/** The limits a policy file has when it leaves them out (the research's "small change": 5 files, 150 lines). */
export const AUTOMERGE_POLICY_DEFAULTS = { maxFiles: 5, maxLines: 150 } as const;

/** A read policy. */
export interface AutomergePolicy {
  maxFiles: number;
  maxLines: number;
  allowedPaths: string[];
  forbiddenPaths: string[];
}

/** Largest file the parser reads, and most patterns per list (a policy is a few lines). */
const MAX_BYTES = 16_384;
const MAX_PATTERNS = 100;
const KEYS = new Set(["version", "max_files", "max_lines", "allowed_paths", "forbidden_paths"]);

/** A scalar without its quotes and trailing comment. */
function scalar(raw: string): string {
  const t = raw.trim();
  const q = /^(["'])(.*)\1\s*(#.*)?$/.exec(t);
  if (q) return q[2]!;
  return t.replace(/\s+#.*$/, "").trim();
}

/** A path pattern: relative, no `..`, no NUL, at most 200 characters. */
function checkPattern(p: string, key: string): string {
  if (!p || p.length > 200 || p.includes("\0") || /^([a-z]:)?[\\/]/i.test(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p)) throw new Error(`${key}: "${p.slice(0, 60)}" must be a relative path pattern without ".."`);
  return p.replace(/\\/g, "/");
}

/** A whole number in a range. */
function int(v: string, key: string, min: number, max: number): number {
  if (!/^\d+$/.test(v)) throw new Error(`${key} must be a whole number`);
  const n = Number(v);
  if (n < min || n > max) throw new Error(`${key} must be between ${min} and ${max}`);
  return n;
}

/**
 * Reads `.kesher/automerge.yml`. Accepts only the documented keys: `key: value` lines, lists as `- item` lines under
 * their key or as `[a, b]` on one line, `#` comments, quoted or plain strings.
 *
 * @param text - The file's text.
 * @returns The policy (missing limits take {@link AUTOMERGE_POLICY_DEFAULTS}).
 * @throws Error naming the first problem (an unknown key, a bad number or path, a list too long, an unknown version).
 */
export function parseAutomergePolicy(text: string): AutomergePolicy {
  if (text.length > MAX_BYTES) throw new Error("the file is too big");
  const raw: Record<string, string | string[]> = {};
  let list: string | undefined;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || /^\s*#/.test(line)) return;
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item) {
      if (!list) throw new Error(`line ${i + 1}: a list item without its key`);
      (raw[list] as string[]).push(scalar(item[1]!));
      return;
    }
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`line ${i + 1}: expected "key: value"`);
    const key = kv[1]!;
    if (!KEYS.has(key)) throw new Error(`line ${i + 1}: unknown key "${key}"`);
    if (key in raw) throw new Error(`line ${i + 1}: "${key}" appears twice`);
    const value = kv[2]!.replace(/\s+#.*$/, "").trim();
    list = undefined;
    if (key.endsWith("_paths")) {
      const inline = /^\[(.*)\]$/.exec(value);
      if (inline) raw[key] = inline[1]!.trim() ? inline[1]!.split(",").map(scalar) : [];
      else if (!value) {
        raw[key] = [];
        list = key;
      } else throw new Error(`line ${i + 1}: ${key} must be a list`);
    } else raw[key] = scalar(value);
  });
  if (raw.version !== undefined && raw.version !== "1") throw new Error(`version ${String(raw.version)} is not known (only 1)`);
  const paths = (key: string): string[] => {
    const v = (raw[key] as string[] | undefined) ?? [];
    if (v.length > MAX_PATTERNS) throw new Error(`${key} has more than ${MAX_PATTERNS} patterns`);
    return v.map((p) => checkPattern(p, key));
  };
  return {
    maxFiles: raw.max_files !== undefined ? int(raw.max_files as string, "max_files", 1, 50) : AUTOMERGE_POLICY_DEFAULTS.maxFiles,
    maxLines: raw.max_lines !== undefined ? int(raw.max_lines as string, "max_lines", 1, 5000) : AUTOMERGE_POLICY_DEFAULTS.maxLines,
    allowedPaths: paths("allowed_paths"),
    forbiddenPaths: paths("forbidden_paths"),
  };
}

/**
 * The settings with the policy laid over them: the smaller limits win; a policy that could not be read turns
 * auto-merge off. No policy: the settings as they are.
 *
 * @param s - Settings › Code autonomy.
 * @param p - The policy's view (see {@link readPolicyView}), if the repository has one.
 * @returns The settings the loop works with.
 */
export function tightenSettings(s: AutonomySettings, p: AutomergePolicyView | undefined): AutonomySettings {
  if (!p) return s;
  if (p.error) return { ...s, autoMerge: false };
  return { ...s, maxFiles: Math.min(s.maxFiles, p.maxFiles), maxLines: Math.min(s.maxLines, p.maxLines) };
}

/**
 * Why the policy keeps a change from merging by itself: files outside its allowed paths or inside its forbidden ones
 * (the limits are already in the tightened settings).
 *
 * @param files - The changed paths (relative, `/`).
 * @param p - The policy's view.
 * @returns Short English reasons, for the review list (empty: the policy allows it).
 */
export function policyWhy(files: readonly string[], p: AutomergePolicyView | undefined): string[] {
  if (!p) return [];
  if (p.error) return [`${AUTOMERGE_POLICY_FILE} could not be read: ${p.error}`];
  const outside = checkPaths([...files], { allowedPaths: p.allowedPaths.length ? p.allowedPaths : ["*"], forbiddenPaths: p.forbiddenPaths, maxFiles: 10_000 }).outside;
  return outside.length ? [`outside ${AUTOMERGE_POLICY_FILE}: ${outside.slice(0, 3).join(", ")}`] : [];
}

/**
 * The policy as the loop and the pages see it, from the file's text.
 *
 * @param text - The file's text, or undefined when the repository has none.
 * @returns The view; undefined without a file; with `error` when it could not be read (auto-merge then stops).
 */
export function readPolicyView(text: string | undefined): AutomergePolicyView | undefined {
  if (text === undefined) return undefined;
  try {
    return { file: AUTOMERGE_POLICY_FILE, ...parseAutomergePolicy(text) };
  } catch (e) {
    return { file: AUTOMERGE_POLICY_FILE, ...AUTOMERGE_POLICY_DEFAULTS, allowedPaths: [], forbiddenPaths: [], error: (e as Error).message.slice(0, 160) };
  }
}
