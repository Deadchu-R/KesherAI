/** Golden fixtures of git-panel.ts, code-review.ts, the PR texts and githubTokenEnv for tests/git_panel.rs (K93).
 * Made up. The git steps run on a throwaway repository that the Rust test builds the same way. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanMessage, commitPrompt, gitBranches, gitCommit, gitDiff, gitPull, gitPush, gitSwitch, recentMessages, validBranch } from "../../../packages/core/src/git-panel.js";
import { numberedDiff, parseReview, reviewPrompt } from "../../../packages/core/src/code-review.js";
import { compareUrl, parsePrText, prPrompt } from "../../../packages/core/src/github-pr.js";
import { githubTokenEnv } from "../../../packages/core/src/git-credential.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const name of ["", "main", "feature/x-1", "-x", "a..b", "a.lock", "a/", "a.", "origin/main", "has space", "עברית", "_a", "a".repeat(100), "a".repeat(101)]) add("branch", { name }, validBranch(name));
for (const text of ["", "  fix: x  ", "<think>a\nb</think>\n\nfix: y", "```\nfix: z\n\nbody\n```", "```text-x\na\n```", "``` x\na\n```", '"quoted\nmessage"', '"', "a <think>no</think>"]) add("clean", { text }, cleanMessage(text));
for (const [diff, recent] of [["d", []], ["x".repeat(30), ["one", "two\n\nbody", "3", "4", "5", "6"]], ["y".repeat(13_000), ["z".repeat(1300)]]] as Array<[string, string[]]>)
  for (const budget of [12_000, 10]) add("commitPrompt", { diff, recent, budget }, commitPrompt(diff, recent, budget));
for (const [slug, base, head] of [["o/r", "main", "feat/a b#c"], ["o/r", "release-1.0", "תיקון"]]) add("compare", { slug, base, head }, compareUrl(slug!, base!, head!));
add("prPrompt", { log: "- a\n".repeat(2000), stat: "s" }, prPrompt("- a\n".repeat(2000), "s"));
for (const text of ["", "TITLE: \"Add x\"\nBODY:\n- a\n- b\n", "title:   spaced  \nbody: one", "\n\n  just a line\nmore", "TITLE:\n\nnext line title", "BODY:\nonly body", "TITLE: `" + "t".repeat(200)]) {
  const r = parsePrText(text);
  add("prText", { text }, [r.title, r.body]);
}
const diff = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,3 +7,4 @@ fn\n keep\n-gone\n+new\n+more\n\\ No newline at end of file\n@@ -9 +20 @@\n+z\nBinary files differ";
for (const d of ["", diff]) add("numbered", { diff: d }, numberedDiff(d));
add("reviewPrompt", { diff }, reviewPrompt(diff));
const files = ["src/a.ts", "b"];
for (const text of ["no list", "[]", "```json\n[{\"file\":\"b/src/a.ts\",\"line\":\"4\",\"severity\":\"bug\",\"note\":\" x \"}]\n```", '[{"file":"other","line":1,"note":"n"},{"file":"b","line":-3.5,"severity":"huge","note":"n"},{"file":"b","line":true,"note":7},{"file":"b","note":""}, 5]', '[null]', "[broken", JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ file: "b", line: i + 0.9, severity: "nit", note: "n".repeat(700) })))])
  for (const list of [files, []]) add("review", { text, files: list }, parseReview(text, list));
add("tokenEnv", { token: "t0k", count: "" }, Object.entries(githubTokenEnv("t0k", {})));
add("tokenEnv", { token: "t0k", count: "3" }, Object.entries(githubTokenEnv("t0k", { GIT_CONFIG_COUNT: "3" })));

// The steps, on a repository of two commits with one changed and one new file.
const root = mkdtempSync(join(tmpdir(), "gitpanel-"));
try {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "Made Up"], ["user.email", "made@up.invalid"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"], ["diff.noprefix", "false"], ["diff.mnemonicprefix", "false"], ["core.abbrev", "7"]]) git("config", key!, value!);
  writeFileSync(join(root, "a.txt"), "one\ntwo\nthree\n");
  git("add", "-A");
  git("commit", "-qm", "first\n\nbody of the first");
  writeFileSync(join(root, "a.txt"), "one\n2\nthree\n");
  writeFileSync(join(root, "new.txt"), "fresh\n");
  add("diff", { path: null, untracked: false }, (await gitDiff(root)).diff);
  add("diff", { path: "a.txt", untracked: false }, (await gitDiff(root, "a.txt")).diff);
  add("diff", { path: "new.txt", untracked: true }, (await gitDiff(root, "new.txt", true)).diff);
  add("commit", { message: "  \r\n " }, [(await gitCommit(root, "  \r\n ")).ok]);
  const done = await gitCommit(root, "second: change\r\n\r\nmore\r\n");
  add("commit", { message: "second: change\r\n\r\nmore\r\n" }, [done.ok, !!done.sha]);
  add("recent", { count: 8 }, await recentMessages(root));
  for (const [name, create] of [["-x", false], ["topic", true], ["topic", true], ["main", false], ["nothing", false], ["origin/x", false]] as Array<[string, boolean]>) add("switch", { name, create }, (await gitSwitch(root, name, create)).ok);
  const branches = await gitBranches(root);
  add("branches", {}, [branches.current ?? null, [...branches.local].sort(), branches.remote]);
  add("push", {}, (await gitPush(root)).ok);
  add("pull", {}, (await gitPull(root)).ok);
} finally {
  rmSync(root, { recursive: true, force: true });
}
writeGolden("git-panel", cases);
