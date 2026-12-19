import assert from "node:assert/strict";
import test from "node:test";
import { parseClaudeLine, claudeArgs } from "./claude-exec.js";
import { refusedNote, testRan } from "./inbox-refused.js";
import { agentPrompt, commandsRule, INBOX_DEFAULTS, TEST_COMMANDS, withTestCommands } from "./task-inbox.js";

test("test:changed is in the default allowed commands and added to an old saved list", () => {
  assert.ok(INBOX_DEFAULTS.commands.includes("pnpm -s test:changed"));
  assert.deepEqual(withTestCommands(["git status"]), ["git status", ...TEST_COMMANDS]);
  assert.ok(claudeArgs({ settings: "s", commands: withTestCommands([]) }).includes("Bash(pnpm -s test:changed:*)"));
});

test("the prompt lists the exact allowed commands", () => {
  const rule = commandsRule(["pnpm -s typecheck", "bad; rm -rf /"]);
  assert.match(rule, /`pnpm -s typecheck`/);
  assert.match(rule, /`pnpm -s test:changed`/);
  assert.ok(!rule.includes("rm -rf"));
  const spec = { title: "T", goal: "G", allowedPaths: ["docs/"], forbiddenPaths: [".env"], check: "pnpm -s typecheck" } as unknown as Parameters<typeof agentPrompt>[0];
  assert.match(agentPrompt(spec, "b", "", ["pnpm -s lint"]), /Shell commands: ONLY .*`pnpm -s lint`/);
});

test("a result's permission_denials are read", () => {
  const line = JSON.stringify({ type: "result", subtype: "success", result: "done", permission_denials: [{ tool_name: "Bash", tool_input: { command: "node --test a.test.ts" } }] });
  const [e] = parseClaudeLine(line);
  assert.deepEqual(e && e.kind === "result" ? e.denied : undefined, ["node --test a.test.ts"]);
});

test("a refused test command with no test run blocks done and names the command", () => {
  const n = refusedNote(["cd x && pnpm -s test"], false);
  assert.equal(n?.blocksDone, true);
  assert.match(n!.text, /cd x && pnpm -s test/);
  assert.equal(refusedNote(["cd x && pnpm -s test"], true)?.blocksDone, false);
  assert.equal(refusedNote(["curl x"], false)?.blocksDone, false);
  assert.equal(refusedNote([], false), undefined);
});

test("testRan: only an allowed test command counts", () => {
  const allowed = withTestCommands(["pnpm -s typecheck"]);
  assert.equal(testRan({ tool: "Bash", args: { command: "pnpm -s test:changed" } }, allowed), true);
  assert.equal(testRan({ tool: "Bash", args: { command: "node --test a.ts" } }, allowed), false);
  assert.equal(testRan({ tool: "Read", args: { command: "pnpm -s typecheck" } }, allowed), false);
});
