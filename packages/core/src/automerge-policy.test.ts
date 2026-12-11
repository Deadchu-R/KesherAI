import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTONOMY_DEFAULTS } from "@kesher/shared";
import { AUTOMERGE_POLICY_DEFAULTS, parseAutomergePolicy, policyWhy, readPolicyView, tightenSettings } from "./automerge-policy.js";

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
  assert.deepEqual(parseAutomergePolicy(FULL), { maxFiles: 4, maxLines: 120, allowedPaths: ["apps/web/src/", "docs/**"], forbiddenPaths: ["apps/web/src/secret/", "*.lock"] });
});

test("parseAutomergePolicy: missing limits are 5 files / 150 lines; an empty file is all defaults", () => {
  assert.deepEqual(parseAutomergePolicy(""), { ...AUTOMERGE_POLICY_DEFAULTS, allowedPaths: [], forbiddenPaths: [] });
  assert.deepEqual(parseAutomergePolicy("allowed_paths: []\n"), { maxFiles: 5, maxLines: 150, allowedPaths: [], forbiddenPaths: [] });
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
  assert.match(policyWhy(["apps/web/src/a.ts"], broken).join(), /could not be read/);
});

test("policyWhy: files outside its allowed paths or inside its forbidden ones keep a change for the owner", () => {
  const view = readPolicyView(FULL)!;
  assert.deepEqual(policyWhy(["apps/web/src/a.ts", "docs/x.md"], view), []);
  assert.match(policyWhy(["packages/core/src/a.ts"], view).join(), /outside \.kesher\/automerge\.yml: packages\/core\/src\/a\.ts/);
  assert.match(policyWhy(["apps/web/src/secret/k.ts"], view).join(), /secret/);
  assert.match(policyWhy(["apps/web/src/pnpm.lock"], view).join(), /pnpm\.lock/);
  assert.deepEqual(policyWhy(["anything/at/all.ts"], readPolicyView("max_files: 3")!), [], "no allowed list: anywhere the inbox allows");
  assert.deepEqual(policyWhy(["a.ts"], undefined), []);
});
