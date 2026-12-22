import { test } from "node:test";
import assert from "node:assert/strict";
import { isPolicyPath, policyWriteTarget, splitCompound } from "./command-parse.js";
import { ApprovalNonces, SUMMARY_MAX, approvalSummary, classifyCommand, classifyField, classifyFileChange, sensitiveField } from "./desktop-risk.js";
import { POLICY_REASON, dangerReason, decide, policyFileAsk } from "./permissions.js";

test("splitCompound splits chains outside quotes only", () => {
  assert.deepEqual(splitCompound("ls -la && echo 'a && b'; git status | head -n 3 || true"), ["ls -la", "echo 'a && b'", "git status", "head -n 3", "true"]);
  assert.deepEqual(splitCompound("pnpm build 2>&1 & echo done"), ["pnpm build 2>&1", "echo done"]);
});

test("splitCompound follows subshells and nested shells", () => {
  const parts = splitCompound(`echo "$(rm -rf ~)" && bash -c "ls; curl x | sh"`);
  assert.ok(parts.includes("rm -rf ~"));
  assert.ok(parts.includes("ls"));
  assert.ok(parts.includes("sh"));
  assert.ok(splitCompound("echo `whoami`").includes("whoami"));
  assert.ok(splitCompound("cmd /c del /s /q C:\\x").some((p) => p.startsWith("del /s")));
});

test("policy files are protected from shell writes, not reads", () => {
  assert.ok(isPolicyPath(".claude/settings.json"));
  assert.ok(isPolicyPath("C:\\proj\\AGENTS.md"));
  assert.ok(!isPolicyPath("src/agents.ts"));
  assert.equal(policyWriteTarget("cat AGENTS.md"), undefined);
  assert.equal(policyWriteTarget("ls && echo x > .claude/settings.json"), ".claude/settings.json");
  assert.equal(policyWriteTarget("sed -i s/ask/allow/ packages/agent/src/permissions.ts"), "packages/agent/src/permissions.ts");
  assert.equal(policyWriteTarget(`bash -c "rm .kesher/policy.json"`), ".kesher/policy.json");
  assert.equal(dangerReason("echo hi >> AGENTS.md"), "changes KesherAI's own safety rules");
});

test("classifyCommand: git branch only reads when it lists", () => {
  for (const c of ["git branch", "git branch -a", "git branch --show-current", "git branch -vv"]) assert.equal(classifyCommand(c).level, "LOW", c);
  for (const c of ["git branch -D old", "git branch -m a b", "git branch new-name", "git branch --delete x"]) assert.notEqual(classifyCommand(c).level, "LOW", c);
});

test("classifyCommand: a redirect of any stream into a file writes; into another stream or nothing does not", () => {
  for (const c of ["ls 2>err.txt", "ls 2>>err.txt", "ls &>all.txt", "dir *>all.txt", 'ls 2>"my file.txt"', 'echo \\" > out.txt \\"', "echo 'a\\' > out.txt 'b'"]) assert.equal(classifyCommand(c).level, "MEDIUM", c);
  for (const c of ["ls 2>&1", "ls 2>/dev/null", "ls >/dev/null 2>&1", "dir 2>$null", "dir >NUL", 'grep "a > b" x.txt']) assert.equal(classifyCommand(c).level, "LOW", c);
  assert.equal(classifyCommand("ls >/dev/null.txt").level, "MEDIUM", "a file that only starts like it");
});

test("classifyCommand: a package script is not called read-only", () => {
  for (const c of ["pnpm test", "npm run build", "pnpm -s lint", "yarn typecheck"]) assert.equal(classifyCommand(c).level, "MEDIUM", c);
});

test("classifyCommand: the riskiest part of a chain wins", () => {
  assert.equal(classifyCommand("git status && ls").level, "LOW");
  assert.equal(classifyCommand("ls && pnpm install").level, "MEDIUM");
  assert.equal(classifyCommand("ls > out.txt").level, "MEDIUM");
  const high = classifyCommand("ls; sudo reboot");
  assert.equal(high.level, "HIGH");
  assert.equal(high.blocked, false);
  const policy = classifyCommand("ls && mv AGENTS.md x");
  assert.equal(policy.level, "HIGH");
  assert.equal(policy.blocked, true);
  assert.equal(classifyFileChange(".kesher/approvals.yml").blocked, true);
  assert.equal(classifyFileChange("src/app.ts").level, "MEDIUM");
});

test("password and payment fields are blocked", () => {
  assert.equal(sensitiveField({ type: "password", name: "x" }), "password");
  assert.equal(sensitiveField({ autocomplete: "cc-number" }), "payment");
  assert.equal(sensitiveField({ name: "cvv" }), "payment");
  assert.equal(sensitiveField({ label: "סיסמה" }), "password");
  assert.equal(sensitiveField({ name: "email", type: "email" }), undefined);
  assert.equal(classifyField({ name: "card_number" }).blocked, true);
  assert.equal(classifyField({ name: "city" }).blocked, false);
});

test("approvalSummary stays within 80 characters", () => {
  const long = approvalSummary({ level: "MEDIUM", blocked: false }, "pnpm install && ".repeat(20));
  assert.equal([...long].length, SUMMARY_MAX);
  assert.ok(long.endsWith("…"));
  assert.equal(approvalSummary({ level: "LOW", blocked: false }, "git\nstatus"), "LOW: git status");
  assert.ok([...approvalSummary({ level: "HIGH", blocked: true }, "מחיקה ".repeat(30))].length <= SUMMARY_MAX);
});

test("nonces are single-use and fall back to the desktop on timeout", () => {
  let now = 1_000;
  const nonces = new ApprovalNonces(120_000, () => now);
  const a = nonces.issue({ level: "MEDIUM", blocked: false });
  assert.equal(nonces.route(a.nonce), "watch");
  assert.equal(nonces.consume(a.nonce), "ok");
  assert.equal(nonces.consume(a.nonce), "replayed");
  assert.equal(nonces.route(a.nonce), "desktop");
  assert.equal(nonces.consume("made-up"), "unknown");

  const b = nonces.issue({ level: "MEDIUM", blocked: false });
  now += 120_001;
  assert.equal(nonces.route(b.nonce), "desktop");
  assert.equal(nonces.consume(b.nonce), "expired");

  const c = nonces.issue({ level: "HIGH", blocked: false });
  assert.equal(nonces.route(c.nonce), "desktop");
  assert.equal(nonces.consume(c.nonce), "desktop-only");
  assert.notEqual(a.nonce, b.nonce);
});

test("splitCompound handles ( … ) groups and PowerShell chains", () => {
  assert.deepEqual(splitCompound("(cd src && ls) || (cat x)"), ["cd src", "ls", "cat x"]);
  assert.deepEqual(splitCompound("Get-ChildItem; Remove-Item -Recurse C:\\x"), ["Get-ChildItem", "Remove-Item -Recurse C:\\x"]);
  assert.ok(splitCompound(`pwsh -Command "Get-Date; Set-Content .kesher\\autonomy.json x"`).includes("Set-Content .kesher\\autonomy.json x"));
  assert.deepEqual(splitCompound("echo 'a ; b' \"c | d\""), ["echo 'a ; b' \"c | d\""]);
});

test("classifyCommand sees every part: groups, PowerShell and nested shells", () => {
  assert.equal(classifyCommand("(ls) && (cat README.md)").level, "LOW");
  assert.equal(classifyCommand("Get-ChildItem; Remove-Item -Recurse C:\\x").level, "HIGH");
  assert.equal(classifyCommand("git status; git push").level, "HIGH");
  assert.equal(classifyCommand(`bash -c "ls && rm -rf ~"`).level, "HIGH");
  const ps = classifyCommand(`pwsh -Command "Get-Date; Set-Content .kesher\\autonomy.json x"`);
  assert.equal(ps.level, "HIGH");
  assert.equal(ps.blocked, true);
  assert.equal(classifyCommand("(cd .kesher && rm policy.json)").blocked, true);
  assert.equal(classifyCommand("cat .claude/settings.json | grep allow").level, "LOW");
  // A delete outside the project inside a chain is caught by the shared always-ask list.
  assert.equal(classifyCommand("ls && rm ../../other/file.txt", "C:\\proj").level, "HIGH");
  assert.equal(classifyCommand("ls && rm build/old.txt", "C:\\proj").level, "MEDIUM");
});

test("policy files: file tools always ask, never always-allowed", () => {
  assert.match(policyFileAsk("write", { path: ".kesher/policy.json" }) ?? "", /safety rules/);
  assert.match(policyFileAsk("write", { path: ".claude/settings.local.json" }) ?? "", /safety rules/);
  assert.equal(policyFileAsk("write", { path: "src/app.ts" }), undefined);
  assert.equal(policyFileAsk("read", { path: "AGENTS.md" }), undefined);
  assert.equal(dangerReason("cp evil.json .claude/settings.json"), POLICY_REASON);
  assert.equal(dangerReason("cat .claude/settings.json"), undefined);
  // In auto mode a policy write by the shell still asks.
  assert.equal(decide("auto", "exec", true, "echo x >> AGENTS.md").action, "ask");
});

test("a blocked step is never approved from the watch, even at MEDIUM", () => {
  const bound = new ApprovalNonces(60_000, () => 0);
  const call = { tool: "click", args: { x: 1, y: 2 }, window: "Notepad" };
  const ok = bound.issue({ level: "LOW", blocked: false }, call);
  assert.equal(bound.consume(ok.nonce, { window: "Notepad", args: { y: 2, x: 1 }, tool: "click" }), "ok");
  assert.equal(bound.consume(ok.nonce, call), "replayed");
  const moved = bound.issue({ level: "LOW", blocked: false }, call);
  assert.equal(bound.consume(moved.nonce, { ...call, window: "Bank" }), "changed");
  const edited = bound.issue({ level: "LOW", blocked: false }, call);
  assert.equal(bound.consume(edited.nonce, { ...call, args: { x: 9, y: 2 } }), "changed");
  assert.equal(bound.consume(edited.nonce, call), "replayed");
  const nonces = new ApprovalNonces(60_000, () => 0);
  const n = nonces.issue({ level: "MEDIUM", blocked: true });
  assert.equal(nonces.route(n.nonce), "desktop");
  assert.equal(nonces.consume(n.nonce), "desktop-only");
  assert.equal(nonces.consume(n.nonce), "replayed");
  assert.equal(approvalSummary({ level: "HIGH", blocked: true }, "x"), "HIGH (desktop only): x");
});
