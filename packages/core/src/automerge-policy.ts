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
 * protected_paths:    # added to AUTOMERGE_PROTECTED_DEFAULTS (never replaces them)
 *   - packages/core/src/billing/
 * forbid_test_deletion: true   # default true
 * ```
 *
 * Without a file the defaults still hold ({@link evaluateAutomerge}): 5 files, 150 lines, the protected paths, no
 * deleted tests. A full example is in docs/rules/automerge.example.yml.
 *
 * The file is read from the base branch (never from the pull request's own branch, which could loosen it) by a small
 * parser for exactly this shape (no YAML dependency in the core). A file that is there but cannot be read fails
 * closed: auto-merge stops until it is fixed, and the reason shows on the Code page and in the chat's autonomy card.
 */
import type { AutomergePolicyView, AutonomySettings } from "@kesher/shared";
import { matchesAny } from "./inbox-policy.js";

/** Where the policy lives in the repository. */
export const AUTOMERGE_POLICY_FILE = ".kesher/automerge.yml";

/** The limits a policy file has when it leaves them out (the research's "small change": 5 files, 150 lines). */
export const AUTOMERGE_POLICY_DEFAULTS = { maxFiles: 5, maxLines: 150 } as const;

/**
 * Paths that never merge by themselves, whatever the file says (a file's `protected_paths` only add to these):
 * CI and the policy folder, auth and approval code, the agent's own rules and risk checks (AGENTS.md, CLAUDE.md, .claude/,
 * the command and desktop risk classifiers, path rules, hidden-character stripping, MCP tool pinning), and manifests (a
 * new dependency or permission runs code or widens what the app may do). Gitignore-style, like the other lists.
 */
export const AUTOMERGE_PROTECTED_DEFAULTS: readonly string[] = [
  ".github/",
  ".kesher/",
  "auth.ts",
  "oauth.ts",
  "permissions.ts",
  "approval*.ts",
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/",
  "command-parse.ts",
  "desktop-risk.ts",
  "path-rules.ts",
  "hidden-chars.ts",
  "mcp-pin.ts",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package-lock.json",
  "yarn.lock",
  ".npmrc",
  "apps/android/**/AndroidManifest.xml",
  "apps/desktop/**/electron-builder*",
];

/** A read policy. */
export interface AutomergePolicy {
  maxFiles: number;
  maxLines: number;
  allowedPaths: string[];
  forbiddenPaths: string[];
  /** {@link AUTOMERGE_PROTECTED_DEFAULTS} plus the file's own `protected_paths`. */
  protectedPaths: string[];
  /** A change that deletes a test file never merges by itself (default true). */
  forbidTestDeletion: boolean;
}

/** The policy when the repository has no file: the defaults above. */
export const AUTOMERGE_DEFAULT_POLICY: AutomergePolicy = {
  ...AUTOMERGE_POLICY_DEFAULTS,
  allowedPaths: [],
  forbiddenPaths: [],
  protectedPaths: [...AUTOMERGE_PROTECTED_DEFAULTS],
  forbidTestDeletion: true,
};

/** Largest file the parser reads, and most patterns per list (a policy is a few lines). */
const MAX_BYTES = 16_384;
const MAX_PATTERNS = 100;
const KEYS = new Set(["version", "max_files", "max_lines", "allowed_paths", "forbidden_paths", "protected_paths", "forbid_test_deletion"]);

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
  const ftd = raw.forbid_test_deletion as string | undefined;
  if (ftd !== undefined && ftd !== "true" && ftd !== "false") throw new Error("forbid_test_deletion must be true or false");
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
    protectedPaths: [...new Set([...AUTOMERGE_PROTECTED_DEFAULTS, ...paths("protected_paths")])],
    forbidTestDeletion: ftd !== "false",
  };
}

/** One changed file, as the evaluator sees it. */
export interface AutomergeFile {
  /** Relative path with `/`. */
  path: string;
  added: number;
  removed: number;
  /** The change deletes the file. */
  deleted?: boolean;
}

/** Test files: `*.test.*`, `*.spec.*`, `_test.go/py`, `*Test.kt/java`, and anything in a `test`/`tests`/`__tests__` folder. */
const TEST_FILE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|Tests?\.(kt|java)$/;

/**
 * Whether a path is a test file (see {@link TEST_FILE}).
 *
 * @param path - Relative path with `/`.
 */
export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path);
}

/**
 * The paths a unified diff deletes (`deleted file mode` after its `diff --git` line).
 *
 * @param diff - A unified diff (`git diff` output).
 * @returns The deleted paths.
 */
export function deletedFromDiff(diff: string): string[] {
  const out: string[] = [];
  let cur: string | undefined;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) cur = diffPath(line);
    else if (cur && (line.startsWith("deleted file mode") || line.startsWith("rename from "))) out.push(cur);
  }
  return out;
}

/** The old path of a `diff --git` line. git quotes a name with non-ASCII or control characters, C style. */
function diffPath(line: string): string | undefined {
  const quoted = /^diff --git "a\/((?:[^"\\]|\\.)*)" "?b\//.exec(line);
  return quoted ? unquoted(quoted[1]!) : /^diff --git a\/(.+) b\/(.+)$/.exec(line)?.[1];
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** The inside of a C-quoted git path: `\327\251` are the UTF-8 bytes of one letter. */
function unquoted(text: string): string {
  const parts = [...text.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)];
  return Buffer.concat(parts.map(([, octal, escaped, plain]) =>
    octal ? Buffer.from([parseInt(octal, 8)]) : escaped ? (Object.hasOwn(C_ESCAPES, escaped) ? Buffer.from([C_ESCAPES[escaped]!]) : Buffer.from(escaped)) : Buffer.from(plain!),
  )).toString("utf8");
}

/** The result of {@link evaluateAutomerge}. */
export interface AutomergeVerdict {
  /** No rule blocks the change (the autonomy loop still needs CI, its own checks and the review). */
  allowed: boolean;
  /** Short English reasons, one per rule that blocks. */
  reasons: string[];
}

/**
 * Judges a change against an auto-merge policy: file count, added + removed lines, allowed paths (empty: anywhere),
 * forbidden and protected paths, and deleted test files. Without a policy the defaults hold
 * ({@link AUTOMERGE_DEFAULT_POLICY}); a policy that could not be read blocks, and its defaults are still checked.
 *
 * @param policy - The read policy or its view; undefined when the repository has no file.
 * @param diff - The changed files.
 * @param opts - `skipSize`: leave out the file and line limits (when they are already in the tightened settings).
 * @returns Whether it may merge by itself, and why not.
 */
export function evaluateAutomerge(policy: AutomergePolicy | AutomergePolicyView | undefined, diff: { files: readonly AutomergeFile[] }, opts: { skipSize?: boolean } = {}): AutomergeVerdict {
  const reasons: string[] = [];
  const err = policy && "error" in policy ? policy.error : undefined;
  if (err) reasons.push(`${AUTOMERGE_POLICY_FILE} could not be read: ${err}`);
  const p: AutomergePolicy = !policy || err ? AUTOMERGE_DEFAULT_POLICY : { ...AUTOMERGE_DEFAULT_POLICY, ...policy, protectedPaths: policy.protectedPaths ?? AUTOMERGE_DEFAULT_POLICY.protectedPaths };
  const files = diff.files;
  const paths = files.map((f) => f.path.replace(/\\/g, "/"));
  if (!opts.skipSize) {
    if (files.length > p.maxFiles) reasons.push(`${files.length} files (policy allows ${p.maxFiles})`);
    const lines = files.reduce((n, f) => n + f.added + f.removed, 0);
    if (lines > p.maxLines) reasons.push(`${lines} lines (policy allows ${p.maxLines})`);
  }
  const outside = paths.filter((f) => (p.allowedPaths.length && !matchesAny(f, p.allowedPaths)) || matchesAny(f, p.forbiddenPaths));
  if (outside.length) reasons.push(`outside ${AUTOMERGE_POLICY_FILE}: ${outside.slice(0, 3).join(", ")}`);
  const prot = paths.filter((f) => matchesAny(f, p.protectedPaths));
  if (prot.length) reasons.push(`protected paths: ${prot.slice(0, 3).join(", ")}`);
  if (p.forbidTestDeletion) {
    const gone = files.filter((f) => f.deleted && isTestFile(f.path.replace(/\\/g, "/"))).map((f) => f.path);
    if (gone.length) reasons.push(`deletes tests: ${gone.slice(0, 3).join(", ")}`);
  }
  return { allowed: !reasons.length, reasons };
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
 * Why the policy keeps a change from merging by itself (see {@link evaluateAutomerge}). With a policy file its limits
 * are already in the tightened settings, so only the path and test rules are added; without one the defaults hold,
 * limits included.
 *
 * @param files - The changed files (relative, `/`), `deleted` when the change deletes them.
 * @param p - The policy's view; undefined when the repository has none.
 * @returns Short English reasons, for the review list (empty: the policy allows it).
 */
export function policyWhy(files: readonly AutomergeFile[], p: AutomergePolicyView | undefined): string[] {
  return evaluateAutomerge(p, { files }, { skipSize: !!p && !p.error }).reasons;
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
    return { file: AUTOMERGE_POLICY_FILE, ...AUTOMERGE_DEFAULT_POLICY, error: (e as Error).message.slice(0, 160) };
  }
}
