/**
 * The first half of the security and performance scan that is due after every 5 builds, done by code instead of by
 * hand: pattern rules run over the lines a range of commits ADDED (never the whole repo, so the report stays short
 * and every finding is new). The rules are cheap heuristics that point at a line to look at; they never block a
 * release. `scripts/scan-diff.ts` reads the git diff and prints the report; this file is pure so it is easy to test.
 */

/** What a rule looks for. */
export type ScanKind = "security" | "performance";

/** One pattern rule. */
export interface ScanRule {
  /** A short stable name, shown in the report. */
  id: string;
  kind: ScanKind;
  /** Matches an added line of code (comments are skipped before this runs). */
  test: RegExp;
  /** When set, the rule only looks at files whose path matches. */
  files?: RegExp;
  /** What to check, in English (the report is for the lead and CI logs). */
  message: string;
}

/** The lines one file gained: `line` is the line number in the new file. */
export interface AddedFile {
  path: string;
  added: Array<{ line: number; text: string }>;
}

/** One line a rule pointed at. */
export interface ScanFinding {
  rule: string;
  kind: ScanKind;
  path: string;
  line: number;
  /** The line, trimmed and cut to 160 characters. */
  text: string;
  message: string;
}

/** Files the scan reads: source code, not tests, boards, docs or generated files. */
const SCANNED = /\.(ts|tsx|js|mjs|cjs)$/i;
const SKIPPED = /(\.test\.|\.spec\.|\/test\/|\/tests\/|\/node_modules\/|\/dist\/|\/vendor\/|^tools\/design\/|\.d\.ts$)/i;

/** The rules. Keep each one narrow: a noisy rule teaches people to ignore the report. */
export const SCAN_RULES: readonly ScanRule[] = [
  { id: "eval", kind: "security", test: /(^|[^\w.$])eval\s*\(|new Function\s*\(/, message: "Runs text as code; use a fixed function or a parser." },
  { id: "shell-template", kind: "security", test: /\bexec(Sync)?\(\s*(`[^`]*\$\{|[^,)]*\+)/, message: "A shell command built from text: pass an argument list to execFile instead." },
  { id: "shell-true", kind: "security", test: /\bshell\s*:\s*true\b/, message: "A child process through a shell: arguments are not safe from injection." },
  { id: "inner-html", kind: "security", test: /\.innerHTML\s*=|dangerouslySetInnerHTML|insertAdjacentHTML\(/, message: "Writes HTML from a string: check that nothing outside the app (a model, a web page, a file) can reach it." },
  { id: "tls-off", kind: "security", test: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/, message: "Turns certificate checks off." },
  { id: "weak-random", kind: "security", test: /Math\.random\(\)/, files: /(auth|token|key|secret|pair|session|nonce|crypto|hub|oauth)/i, message: "Math.random is not secret; use crypto.randomBytes / randomUUID for anything that guards access." },
  { id: "bind-all", kind: "security", test: /["']0\.0\.0\.0["']|host\s*:\s*["']::["']/, message: "Listens on every network address: should be loopback or an address the user chose." },
  { id: "secret-compare", kind: "security", test: /\b\w*(token|secret|signature|hmac|password)\w*\s*[!=]==\s*[\w.("'`]/i, message: "A secret compared with ===: use timingSafeEqual." },
  { id: "path-join-input", kind: "security", test: /\b(join|resolve)\(\s*[^)]*\b(req|request)\.(body|query|params)\b/, message: "A file path built from a request: check it stays inside its folder." },
  { id: "sync-io-route", kind: "performance", files: /packages\/core\/src\/(routes\/|server)/, test: /\b(readFileSync|writeFileSync|readdirSync|statSync|execSync|spawnSync|existsSync)\(/, message: "Blocks the server for every request while it runs; use the async version." },
  { id: "deep-clone-json", kind: "performance", test: /JSON\.parse\(\s*JSON\.stringify\(/, message: "Copies a whole structure through text; use structuredClone or copy only what changes." },
  { id: "interval-core", kind: "performance", files: /packages\/core\/src\//, test: /\bsetInterval\(/, message: "A repeating timer in the server: check it is cleared on close, uses unref(), and does no work when nothing changed." },
  { id: "await-in-loop-fetch", kind: "performance", test: /for\s*\(.*\)\s*\{?\s*(await\s+)?fetch\(/, message: "A network call in a loop: run them together (bounded) or batch." },
];

/** True for a line that is only a comment (it is not code, so no rule applies). */
function isComment(text: string): boolean {
  const t = text.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

/**
 * Runs the rules over the added lines of the changed files.
 *
 * @param files - The files with the lines they gained ({@link parseDiffAdded}).
 * @param rules - The rules (default {@link SCAN_RULES}).
 * @returns The findings in file and line order; a line matches each rule at most once.
 */
export function scanAddedLines(files: readonly AddedFile[], rules: readonly ScanRule[] = SCAN_RULES): ScanFinding[] {
  const out: ScanFinding[] = [];
  for (const f of files) {
    if (!SCANNED.test(f.path) || SKIPPED.test(`/${f.path}`)) continue;
    for (const a of f.added) {
      if (isComment(a.text)) continue;
      for (const r of rules) {
        if (r.files && !r.files.test(f.path)) continue;
        if (r.test.test(a.text)) out.push({ rule: r.id, kind: r.kind, path: f.path, line: a.line, text: a.text.trim().slice(0, 160), message: r.message });
      }
    }
  }
  return out;
}

/**
 * Reads the added lines out of a unified diff made with `git diff -U0`. Deleted files and binary files add nothing.
 *
 * @param diff - The diff text.
 */
export function parseDiffAdded(diff: string): AddedFile[] {
  const files: AddedFile[] = [];
  let cur: AddedFile | undefined;
  let line = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("+++ ")) {
      const p = raw.slice(4).trim();
      cur = p === "/dev/null" ? undefined : { path: p.replace(/^b\//, ""), added: [] };
      if (cur) files.push(cur);
    } else if (raw.startsWith("@@")) {
      const m = /\+(\d+)(?:,(\d+))?/.exec(raw);
      line = m ? Number(m[1]) : 0;
    } else if (cur && raw.startsWith("+") && !raw.startsWith("+++")) {
      cur.added.push({ line, text: raw.slice(1) });
      line++;
    }
  }
  return files.filter((f) => f.added.length > 0);
}

/**
 * Turns findings into the report lines the terminal and CI show, grouped by kind.
 *
 * @param findings - From {@link scanAddedLines}.
 * @returns Lines of text; one "nothing found" line when there are none.
 */
export function formatScanReport(findings: readonly ScanFinding[]): string[] {
  if (findings.length === 0) return ["No pattern findings in the added lines (the review of what the patterns cannot see is still needed)."];
  const out: string[] = [];
  for (const kind of ["security", "performance"] as const) {
    const list = findings.filter((f) => f.kind === kind);
    if (list.length === 0) continue;
    out.push(`${kind}: ${list.length}`);
    for (const f of list) out.push(`  [${f.rule}] ${f.path}:${f.line}  ${f.text}`, `      -> ${f.message}`);
  }
  return out;
}
