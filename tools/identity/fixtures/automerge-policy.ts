/** Golden fixtures of the repository's auto-merge policy, for tests/automerge_policy.rs (UA3.2). Everything is made up. */
import { AUTOMERGE_DEFAULT_POLICY, AUTOMERGE_POLICY_DEFAULTS, AUTOMERGE_PROTECTED_DEFAULTS, deletedFromDiff, evaluateAutomerge, isTestFile, policyWhy, readPolicyView, tightenSettings, type AutomergeFile } from "../../../packages/core/src/automerge-policy.js";
import { matchesAny } from "../../../packages/core/src/inbox-policy.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [{ fn: "defaults", o: [[...AUTOMERGE_PROTECTED_DEFAULTS], AUTOMERGE_POLICY_DEFAULTS.maxFiles, AUTOMERGE_POLICY_DEFAULTS.maxLines, AUTOMERGE_DEFAULT_POLICY.forbidTestDeletion] }];
let seed = 3;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(a: readonly T[], max: number): T[] => Array.from({ length: rand(max + 1) }, () => one(a));

// The file reader.
const LINES = [
  "version: 1", "version: 2", "version: '1'", "version: \"1\" # c", "version:1", "max_files: 3", "max_files: 0", "max_files: 51", "max_files: 050", "max_files: -1", "max_files: 1.5", "max_files:", "max_files: 99999999999999999999",
  "max_lines: 5000", "max_lines: 5001", "max_lines: '200' # x", "max_lines : 3", "Max_lines: 3", "allowed_paths:", "forbidden_paths:", "protected_paths:", "allowed_paths: []", "allowed_paths: [ ]", "allowed_paths: [a/, \"b c\", 'd#e'] # z", "forbidden_paths: [\"*.lock\", docs/]", "protected_paths: nope", "allowed_paths: [a,]", "allowed_paths: #c",
  "  - apps/web/", "  - \"docs/\" # note", " - '../x'", "  - /abs", "  - C:\\x", "  - a\\..\\b", "  - a..b", "  -", "  - ", "  -x", "  - a #b", "  - a#b", "  - \"a\" \"b\"", "  - 'a' #'", "  - \"unclosed", "\t- tabbed", "- not indented", "  - packages\\core", `  - ${"p".repeat(201)}`, `  - ${"p".repeat(200)}`, "  - a\u0000b", "  - שלום/", "  - a\u2028b", "  - a\u00a0# c", "  - x\r",
  "forbid_test_deletion: true", "forbid_test_deletion: false", "forbid_test_deletion: \"false\"", "forbid_test_deletion: yes", "unknown: 1", "plain text", "# comment", "   # indented", "", "   ", "\u00a0", "version: 1\r", "  nested: 1", "max_files: 3 # c # d",
];
const view = (text: string | undefined) => readPolicyView(text) ?? null;
for (const l of LINES) for (const t of [l, `allowed_paths:\n${l}`, `${l}\nversion: 1`]) cases.push({ fn: "parse", i: t, o: view(t) });
for (let n = 0; n < 600; n++) {
  const t = Array.from({ length: 1 + rand(6) }, () => one(LINES)).join(one(["\n", "\n", "\r\n"]));
  cases.push({ fn: "parse", i: t, o: view(t) });
}
for (const t of ["x".repeat(16385), `# ${"x".repeat(16382)}`, `allowed_paths:\n${"  - a\n".repeat(101)}`, `protected_paths:\n${"  - a\n".repeat(100)}`]) cases.push({ fn: "parse", i: t, o: view(t) });
cases.push({ fn: "parse", i: null, o: view(undefined) });

// The judgement, over many patterns and paths: the matcher is another library here.
const PATTERNS = [...AUTOMERGE_PROTECTED_DEFAULTS, "docs/", "docs", "apps/web/src/", "*.lock", "!docs/keep.md", "**/x/*.ts", "a/**/b", "a?c", "[ab].md", "a[", "{a,b}", "\\#x", "#c", "x/", "x/*", "x/**", "/root.md", "*.TS", "a b", "a ", "**", "*", "!*", "שלום/", "😀.md", "a**b", "[!a].md", "\\!x", "dir/[", "?", "src//x", "./x", "x/.", "**/", "a\\", "[]", "[z-a]", "*.{ts}"];
const PATHS = ["docs/a.md", "docs/keep.md", "docs", "apps/web/src/App.tsx", "apps/web/src", "x.lock", "a/x/y.ts", "a/b", "a/q/r/b", "abc", "a.md", "b.md", "c.md", "a[", "{a,b}", "#x", "x", "x/y", "x/y/z", "root.md", "sub/root.md", "A.ts", "a b", "a", "a ", "שלום/x", "😀.md", "axxb", "dir/[", "auth.ts", "deep/Auth.ts", "AUTH.TS", "approval-log.ts", ".github/workflows/ci.yml", ".kesher/automerge.yml", ".claude", "package.json", "apps/android/app/src/main/AndroidManifest.xml", "apps/desktop/electron-builder.yml", "docs\\a.md", "a.test.ts", "x.spec.cjsx", "tests/a.rs", "test/x", "__tests__/y", "mytests/a", "a_test.go", "a_test.py", "FooTest.kt", "FooTests.java", "Test.kt", "a.test.tsz", "tests", ".env", "..a", "a/.."];
const OUTSIDE = ["", "/etc/x", "./a", "../a", ".", "..", "...", ".../a"];
const judge = (p: unknown, files: AutomergeFile[], skipSize: boolean) => {
  try {
    return evaluateAutomerge(p as never, { files }, { skipSize });
  } catch {
    return "throws";
  }
};
for (const g of PATTERNS) {
  const row: string[] = [];
  for (const p of PATHS) row.push(matchesAny(p, [g]) ? "1" : "0");
  cases.push({ fn: "match", g, paths: PATHS, o: row.join("") });
}
// Judged whole only with lines and paths both matchers read alike; the others are the sweeps' (stricter only).
const ALIKE = PATTERNS.filter((x) => x === "[ab].md" || x === "[!a].md" || !/[[\]\\]/.test(x));
const PLAIN = PATHS.filter((p) => /^[ -~]*$/.test(p));
const file = (): AutomergeFile => ({ path: rand(20) ? one(PLAIN) : one(OUTSIDE), added: rand(120), removed: rand(120), ...(rand(3) === 0 ? { deleted: true } : {}) });
for (let n = 0; n < 700; n++) {
  const lines = [one(["", "max_files: 2", "max_files: 50"]), one(["", "max_lines: 10", "max_lines: 5000"]), one(["", "forbid_test_deletion: false"])];
  for (const key of ["allowed_paths", "forbidden_paths", "protected_paths"]) if (!rand(3)) lines.push(`${key}:`, ...some(ALIKE.filter((x) => !/^[!#]/.test(x) || rand(2)), 4).map((x) => `  - '${x}'`));
  if (!rand(12)) lines.push("bad");
  const text = rand(5) ? lines.join("\n") : undefined;
  const v = readPolicyView(text);
  const files = some([0, 1, 2, 3], 6).map(file);
  const skip = !rand(4);
  const settings = { autoMerge: !!rand(2), maxFiles: 1 + rand(50), maxLines: 10 + rand(4990) };
  const t = tightenSettings(settings as never, v);
  let why: unknown;
  try {
    why = policyWhy(files, v);
  } catch {
    why = "throws";
  }
  cases.push({ fn: "judge", text: text ?? null, files, skip, settings, o: { verdict: judge(v, files, skip), tight: t, why } });
}

for (const p of PATHS) cases.push({ fn: "isTest", i: p, o: isTestFile(p) });
const DIFF = ["diff --git a/x.ts b/x.ts", "diff --git a/a b/c b/a b/c", "diff --git a/y b/", "diff --git \"a/q\" \"b/q\"", "diff --git a/ b/z", "deleted file mode 100644", "new file mode 100644", " deleted file mode", "@@ -1 +1 @@", "", "diff --git a/s b/t\r", "diff --git \"a/\\327\\251.test.ts\" \"b/\\327\\251.test.ts\"", "diff --git \"a/a\\tb\\\"c\\\\d\" \"b/x\"", "diff --git \"a/q\\303\" b/r", "diff --git \"a/open b/z", "diff --git other"];
for (let n = 0; n < 400; n++) {
  const d = some(DIFF, 8).join(one(["\n", "\r\n"]));
  cases.push({ fn: "deleted", i: d, o: deletedFromDiff(d) });
}
// Random lines over random paths: this matcher may be stricter than the TypeScript's, never looser.
const ATOMS = ["a", "b", "c", "x", "A", "/", "/", "*", "*", "**", "?", "[ab]", "[a-c]", "[!a]", "[^a]", "[z-a]", "[a-]", "[", "]", "\\", "!", "#", " ", ".", "-", "{", "}", ",", "é", "É", "ש", "😀", "\t"];
const word = (atoms: readonly string[], max: number) => Array.from({ length: 1 + rand(max) }, () => one(atoms)).join("");
const PARTS = ["a", "b", "c", "x", "A", "/", "/", ".", " ", "-", "[", "]", "!", "#", "{", "}", "é", "É", "ש", "😀", "ab", "\t", "?", "*"];
for (let n = 0; n < 600; n++) {
  const globs = rand(4) ? [word(ATOMS, 6)] : [word(ATOMS, 5), word(ATOMS, 5), ...(rand(2) ? [`!${word(ATOMS, 3)}`] : [])];
  const paths = Array.from({ length: 24 }, () => word(PARTS, 7)).filter((p) => !/^\/|^\.{1,2}(\/|$)|\/\/|\/$|(^|\/)\.{1,2}(\/|$)/.test(p));
  cases.push({ fn: "fuzz", globs, paths, o: paths.map((p) => (matchesAny(p, globs) ? "1" : "0")).join("") });
}
writeGolden("automerge-policy", cases);
