import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTONOMY_DEFAULTS } from "@kesher/shared";
import { AUTOMERGE_DEFAULT_POLICY, AUTOMERGE_POLICY_DEFAULTS, AUTOMERGE_PROTECTED_DEFAULTS, deletedFromDiff, evaluateAutomerge, isTestFile, parseAutomergePolicy, policyWhy, readPolicyView, tightenSettings, type AutomergeFile } from "./automerge-policy.js";

/** Changed files of 1 added line each. */
const f = (...paths: string[]): AutomergeFile[] => paths.map((path) => ({ path, added: 1, removed: 0 }));
const EXTRA = { protectedPaths: [...AUTOMERGE_PROTECTED_DEFAULTS], forbidTestDeletion: true };

const FULL = `# KesherAI's auto-merge policy
version: 1
max_files: 4   # small
max_lines: 120
allowed_paths:
  - apps/web/src/
  - "docs/**"
forbidden_paths: [apps/web/src/secret/, '*.lock']
`;

test("parseAutomergePolicy reads every key, comments, quoted and inline lists", () => {
  assert.deepEqual(parseAutomergePolicy(FULL), { maxFiles: 4, maxLines: 120, allowedPaths: ["apps/web/src/", "docs/**"], forbiddenPaths: ["apps/web/src/secret/", "*.lock"], ...EXTRA });
});

test("parseAutomergePolicy: missing limits are 5 files / 150 lines; an empty file is all defaults", () => {
  assert.deepEqual(parseAutomergePolicy(""), { ...AUTOMERGE_POLICY_DEFAULTS, allowedPaths: [], forbiddenPaths: [], ...EXTRA });
  assert.deepEqual(parseAutomergePolicy("allowed_paths: []\n"), { maxFiles: 5, maxLines: 150, allowedPaths: [], forbiddenPaths: [], ...EXTRA });
});

test("parseAutomergePolicy refuses what it does not know or what could escape the repository", () => {
  assert.throws(() => parseAutomergePolicy("max_file: 3"), /unknown key "max_file"/);
  assert.throws(() => parseAutomergePolicy("max_files: 0"), /between 1 and 50/);
  assert.throws(() => parseAutomergePolicy("max_lines: lots"), /whole number/);
  assert.throws(() => parseAutomergePolicy("version: 2"), /version 2/);
  assert.throws(() => parseAutomergePolicy("allowed_paths:\n  - ../outside"), /relative path pattern/);
  assert.throws(() => parseAutomergePolicy("forbidden_paths: [/etc/passwd]"), /relative path pattern/);
  assert.throws(() => parseAutomergePolicy("allowed_paths: apps/"), /must be a list/);
  assert.throws(() => parseAutomergePolicy("  - apps/"), /without its key/);
  assert.throws(() => parseAutomergePolicy("max_files: 3\nmax_files: 4"), /appears twice/);
  assert.throws(() => parseAutomergePolicy(`allowed_paths: [${Array.from({ length: 101 }, (_, i) => `p${i}`).join(", ")}]`), /more than 100/);
});

test("tightenSettings: only stricter; a broken file turns auto-merge off; no file changes nothing", () => {
  const s = { ...AUTONOMY_DEFAULTS };
  assert.equal(tightenSettings(s, undefined), s);
  const view = readPolicyView(FULL)!;
  assert.deepEqual([tightenSettings(s, view).maxFiles, tightenSettings(s, view).maxLines], [4, 120]);
  const loose = readPolicyView("max_files: 50\nmax_lines: 5000")!;
  assert.deepEqual([tightenSettings(s, loose).maxFiles, tightenSettings(s, loose).maxLines], [s.maxFiles, s.maxLines], "a policy never loosens");
  const broken = readPolicyView("oops")!;
  assert.match(broken.error!, /expected "key: value"/);
  assert.equal(tightenSettings(s, broken).autoMerge, false);
  assert.match(policyWhy(f("apps/web/src/a.ts"), broken).join(), /could not be read/);
});

test("policyWhy: files outside its allowed paths or inside its forbidden ones keep a change for the owner", () => {
  const view = readPolicyView(FULL)!;
  assert.deepEqual(policyWhy(f("apps/web/src/a.ts", "docs/x.md"), view), []);
  assert.match(policyWhy(f("packages/core/src/a.ts"), view).join(), /outside \.kesher\/automerge\.yml: packages\/core\/src\/a\.ts/);
  assert.match(policyWhy(f("apps/web/src/secret/k.ts"), view).join(), /secret/);
  assert.match(policyWhy(f("apps/web/src/pnpm.lock"), view).join(), /pnpm\.lock/);
  assert.deepEqual(policyWhy(f("anything/at/all.ts"), readPolicyView("max_files: 3")!), [], "no allowed list: anywhere the inbox allows");
  assert.deepEqual(policyWhy(f("a.ts"), undefined), [], "no file: the defaults, which a small clean change passes");
});

test("evaluateAutomerge: a small clean change passes; missing file means the defaults", () => {
  assert.deepEqual(evaluateAutomerge(undefined, { files: f("apps/web/src/a.ts", "docs/b.md") }), { allowed: true, reasons: [] });
  assert.deepEqual(evaluateAutomerge(readPolicyView(undefined), { files: f("apps/web/src/a.ts") }).allowed, true);
  assert.equal(AUTOMERGE_DEFAULT_POLICY.maxFiles, 5);
  assert.equal(AUTOMERGE_DEFAULT_POLICY.maxLines, 150);
});

test("evaluateAutomerge: every rule blocks on its own", () => {
  const why = (files: AutomergeFile[], text?: string) => evaluateAutomerge(text === undefined ? undefined : readPolicyView(text), { files }).reasons.join(" | ");
  assert.match(why(f("a1.ts", "a2.ts", "a3.ts", "a4.ts", "a5.ts", "a6.ts")), /6 files \(policy allows 5\)/);
  assert.match(why([{ path: "a.ts", added: 100, removed: 51 }]), /151 lines \(policy allows 150\)/);
  assert.match(why(f("packages/core/src/a.ts"), "allowed_paths: [apps/web/src/]"), /outside \.kesher\/automerge\.yml/);
  assert.match(why(f("apps/web/src/x.ts"), "forbidden_paths: [apps/web/]"), /outside/);
  for (const p of [".github/workflows/ci.yml", ".kesher/automerge.yml", "packages/core/src/auth.ts", "packages/agent/src/permissions.ts", "packages/core/src/approval-rules.ts", "apps/web/package.json", "pnpm-lock.yaml", "apps/android/app/src/main/AndroidManifest.xml", "apps/desktop/electron-builder.yml", "AGENTS.md", "packages/web/CLAUDE.md", ".claude/settings.json", "packages/agent/src/command-parse.ts", "packages/agent/src/desktop-risk.ts", "packages/agent/src/path-rules.ts", "packages/shared/src/hidden-chars.ts", "packages/core/src/mcp-pin.ts"]) {
    assert.match(why(f(p)), /protected paths/, p);
  }
  assert.match(why(f("apps/web/src/a.ts"), "protected_paths: [apps/web/]"), /protected paths/, "a file's protected paths add to the defaults");
  assert.match(why(f(".github/x.yml"), "protected_paths: [docs/]"), /protected paths/, "and never replace them");
  assert.match(why([{ path: "packages/core/src/a.test.ts", added: 0, removed: 9, deleted: true }]), /deletes tests: packages\/core\/src\/a\.test\.ts/);
  assert.equal(why([{ path: "packages/core/src/a.test.ts", added: 0, removed: 9, deleted: true }], "forbid_test_deletion: false"), "");
  assert.equal(why([{ path: "packages/core/src/a.test.ts", added: 0, removed: 9 }]), "", "an edited test is fine");
});

test("evaluateAutomerge: a bad file blocks with a reason and still checks the defaults", () => {
  const v = evaluateAutomerge(readPolicyView("forbid_test_deletion: maybe"), { files: f(".github/x.yml") });
  assert.equal(v.allowed, false);
  assert.match(v.reasons[0]!, /could not be read: forbid_test_deletion must be true or false/);
  assert.match(v.reasons.join(), /protected paths/);
  assert.match(evaluateAutomerge(readPolicyView("nope"), { files: f("a.ts") }).reasons.join(), /could not be read/);
});

test("policyWhy: with a file its limits are left to the settings; without one the default limits hold", () => {
  const six = f("a1.ts", "a2.ts", "a3.ts", "a4.ts", "a5.ts", "a6.ts");
  assert.deepEqual(policyWhy(six, readPolicyView("max_files: 5")!), []);
  assert.match(policyWhy(six, undefined).join(), /6 files/);
});

test("isTestFile and deletedFromDiff", () => {
  for (const p of ["a/b.test.ts", "x.spec.tsx", "tests/a.py", "src/__tests__/a.js", "pkg/a_test.go", "app/FooTest.kt"]) assert.equal(isTestFile(p), true, p);
  for (const p of ["src/testing.ts", "src/contest.ts", "docs/x.md"]) assert.equal(isTestFile(p), false, p);
  const diff = "diff --git a/x.test.ts b/x.test.ts\ndeleted file mode 100644\n--- a/x.test.ts\n+++ /dev/null\ndiff --git a/y.ts b/y.ts\n--- a/y.ts\n+++ b/y.ts\n";
  assert.deepEqual(deletedFromDiff(diff), ["x.test.ts"]);
  assert.deepEqual(deletedFromDiff("diff --git a/y.test.ts b/y.ts\nsimilarity index 100%\nrename from y.test.ts\nrename to y.ts\n"), ["y.test.ts"]);
});

test("deletedFromDiff reads the quoted names git writes for non-ASCII paths", () => {
  const diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\ndiff --git "a/\\327\\251.test.ts" "b/\\327\\251.test.ts"\ndeleted file mode 100644\n';
  assert.deepEqual(deletedFromDiff(diff), ["ש.test.ts"]);
});
