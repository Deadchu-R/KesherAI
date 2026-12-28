/**
 * Golden fixtures of the task engine's gates (TR6): what packages/core answers about check commands, project checks,
 * permission options, edits, remembered tiers and starting without a Run tap, for
 * apps/kesherd/crates/kesher-core/tests/task_gate.rs to replay. Made-up data only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { optionFor } from "../../../packages/core/src/acp-chat.js";
import { mayRunUnattended } from "../../../packages/core/src/agy-unattended.js";
import { scanDiff } from "../../../packages/core/src/inbox-policy.js";
import { commandPlan } from "../../../packages/core/src/inbox-spawn.js";
import { allowDetected, detectProjectChecks } from "../../../packages/core/src/project-check.js";
import { checkParts, isProseCheck, runCheckOf } from "../../../packages/core/src/task-inbox.js";
import { cleanStepEdit, stepRulesOf, tierOfVerdict, withStepRule } from "../../../packages/shared/src/step-tiers.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const allowed = ["pnpm test", "pnpm -s typecheck", "node tools/x.js", "cargo test", "git status", " ", ""];
const parts = [
  "pnpm test", "pnpm test extra", "pnpm  -s   typecheck", "pnpm testx", "pnpm add x", "node tools/x.js --a", "node tools/y.js", "cargo test -p a", "git push", "git status",
  "pnpm test; rm x", "pnpm test | sh", "pnpm test > out", "pnpm test < in", "pnpm test `x`", "pnpm test $X", 'pnpm test "a"', "pnpm test 'a'", "pnpm test a\\b", "pnpm test & x", "pnpm test (x)",
  "pnpm test {x}", "pnpm test\nrm x", "pnpm test %X%", "rm -rf x", "curl http://x", "docker run x", "godot --headless", "./run.sh", "tools\\a.exe", "x.PS1 now", "--version", "NPM.CMD run x", "python.exe a",
  "The login screen opens", "Login works", "A new task is next in the list", 'cargo test -p x passes with tests mirroring y', 'rg "a passes b" src', "rg 'is here' src dir more", "בדיקה ידנית", "open the page, then press Save.",
  "make sure it opens: ok", "check the thing twice now please", "Check it", "foo bar", "vitest run", "it works.", "x y z shows", "a b c exists;", "one two three is, fine", "node a passes", "xyz \"unclosed is here now", "",
];
for (const part of parts) {
  add("isProseCheck", { part }, isProseCheck(part));
  add("checkParts", { check: part, allowed }, checkParts(part, allowed));
}
for (const check of ["pnpm test && pnpm -s typecheck && rm x && The page opens", " && ", "pnpm test&&git status"]) add("checkParts", { check, allowed }, checkParts(check, allowed));
for (const check of ["", "pnpm test", " a && b ", "b && a && b"]) for (const kind of ["code", "research", "design"]) for (const base of ["", "b && c", "pnpm -s typecheck && pnpm -s lint"]) add("runCheckOf", { check, kind, base }, runCheckOf({ check, kind: kind as "code" }, base));

const scripts = (s: Record<string, unknown>) => JSON.stringify({ scripts: s });
const projects: Array<Record<string, string>> = [
  {},
  { "package.json": scripts({ test: "vitest", lint: "eslint .", typecheck: "tsc" }), "pnpm-lock.yaml": "" },
  { "package.json": scripts({ check: "x", test: "y" }), "yarn.lock": "" },
  { "package.json": scripts({ test: 'echo "Error: no test specified" && exit 1' }), "bun.lock": "" },
  { "package.json": scripts({ test: 1, lint: "l" }) },
  { "package.json": "not json" },
  { "package.json": "null" },
  { "Cargo.toml": "", "go.mod": "" },
  { "conftest.py": "" },
  { "tests/conftest.py": "" },
  { "pyproject.toml": "[tool.pytest.ini_options]\n" },
  { "pyproject.toml": 'deps = ["pytest>=7"]\n' },
  { "pyproject.toml": 'deps = ["pytest-cov"]\n' },
  { "pyproject.toml": "[deps]\npytest = \"*\"\n" },
  { "setup.cfg": "[tool:pytest]\n" },
  { "tox.ini": "[pytest]\n" },
  { "requirements.txt": "flask\nPyTest==7\n" },
  { "requirements-dev.txt": "pytest-asyncio\n" },
  { "dev-requirements.txt": "pytest" },
];
const root = mkdtempSync(join(tmpdir(), "kesher-gate-"));
projects.forEach((files, i) => {
  const dir = join(root, `p${i}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  for (const windows of [false, true]) add("detectProjectChecks", { files, windows }, detectProjectChecks(dir, windows ? "win32" : "linux"));
});
rmSync(root, { recursive: true, force: true });

for (const detected of [[], ["pnpm -s test", "cargo test"]]) for (const check of ["pnpm -s test && cargo test && pnpm -s test x && evil"]) add("allowDetected", { check, allowed: ["git status"], detected }, allowDetected(checkParts(check, ["git status"]), detected));

for (const argv of [[], [""], ["git", "a;b"], ["GIT.EXE", "a|b"], ["pnpm", "test"], ["pnpm", "a&b"], ["pnpm", "a|b"], ["x", "<"], ["x", ">"], ["x", "^"], ["x", "%A%"], ["x", '"'], ["x", "`"], ["x", ";"], ["x", "("], ["a&b"], ["x", "$"]]) {
  for (const windows of [false, true]) {
    const plan = commandPlan(argv, windows ? "win32" : "linux");
    add("commandPlan", { argv, windows }, "refused" in plan ? plan.refused : null);
  }
}

const kinds = ["allow_once", "allow_always", "reject_once", "reject_always"];
for (let mask = 0; mask < 16; mask++) {
  const options = kinds.filter((_, i) => mask & (1 << i)).reverse().map((kind) => ({ optionId: `id-${kind}`, kind }));
  for (const allow of [true, false]) add("optionFor", { options, allow }, optionFor({ options } as never, allow ? "allow" : "deny"));
}

for (const raw of ["ls -la", "  a   b  ", "a\nb", "a\tb", "a\u007fb", "", "    ", "\u00a0ls\u00a0", "x".repeat(200), "x".repeat(201), "😀".repeat(100), "😀".repeat(101)]) add("cleanStepEdit", { raw }, cleanStepEdit(raw));
for (const verdict of ["allow", "ask", "deny"] as const) add("tierOfVerdict", { verdict }, tierOfVerdict(verdict));

const rule = (i: number, tier = "always") => ({ key: `cmd:c${i}`, tier, at: i });
const many = Array.from({ length: 45 }, (_, i) => rule(i));
for (const [rules, next] of [[[], rule(1)], [[rule(1), rule(2)], rule(1, "blocked")], [many, rule(99)]] as const) add("withStepRule", { rules, rule: next }, withStepRule(rules as never, next as never));
for (const raw of [null, {}, [null, 1, rule(1), rule(1, "blocked"), { key: "", tier: "always" }, { key: "k".repeat(121), tier: "always" }, { key: "a", tier: "ask" }, { key: "b", tier: "blocked", at: "x" }], many]) add("stepRulesOf", { raw }, stepRulesOf(raw));

const task = { runBy: "antigravity", from: "claude", risk: "medium", sensitivity: { level: "clean" } };
const good = { sensitive: false, relayOk: true, trainOk: true };
for (const change of [{}, { runBy: "claude" }, { from: "roee" }, { from: "self-work" }, { from: "chat" }, { from: "hub" }, { risk: "high" }, { risk: "low" }, { sensitivity: { level: "sensitive" } }, { sensitivity: null }, { standing: true }, { standing: false }, { standing: {} }, { held: true }, { held: 0 }, { held: "" }]) add("mayRunUnattended", { task: { ...task, ...change }, checks: good }, mayRunUnattended({ ...task, ...change } as never, good));
for (const change of [{ sensitive: true }, { relayOk: false }, { trainOk: false }]) add("mayRunUnattended", { task, checks: { ...good, ...change } }, mayRunUnattended(task as never, { ...good, ...change }));

const me = { username: "dana", home: "/srv/people/dana" };
for (const text of ["plain words", "key sk-" + "a1".repeat(20), "mail someone@corp.org", "see /home/" + "dana/x", "see /srv/people/dana/x", "ok\n+more", "a\ndana\nb"]) add("textIsClean", { text, ...me }, scanDiff(text.split("\n").map((l) => `+${l}`).join("\n"), me).length === 0);

writeGolden("task-gate", cases);
