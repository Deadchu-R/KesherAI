import { test } from "node:test";
import assert from "node:assert/strict";
import { CLAUDE_DEFAULTS, claudeRunChoice, isClaudeTaskModel } from "./claude-code.js";

test("Claude Code defaults: a cheap model at medium effort (12-MP)", () => {
  assert.deepEqual(claudeRunChoice(CLAUDE_DEFAULTS), { model: "sonnet", effort: "medium" });
  // Older settings with no effort leave it to Claude Code.
  assert.deepEqual(claudeRunChoice({ model: "" }), { model: "", effort: "" });
});

test("claudeRunChoice: the task's own model and effort win", () => {
  const s = { model: "sonnet", effort: "medium" as const };
  assert.deepEqual(claudeRunChoice(s, "opus@high"), { model: "opus", effort: "high" });
  assert.deepEqual(claudeRunChoice(s, "@low"), { model: "sonnet", effort: "low" });
  assert.deepEqual(claudeRunChoice(s, "haiku"), { model: "haiku", effort: "medium" });
  assert.deepEqual(claudeRunChoice(s, "claude-opus-5-5@max"), { model: "claude-opus-5-5", effort: "max" });
});

test("isClaudeTaskModel: aliases, ids and @effort; nothing else", () => {
  for (const m of ["sonnet", "opus@high", "@low", "claude-opus-5-5", "opus[1m]@xhigh"]) assert.equal(isClaudeTaskModel(m), true, m);
  for (const m of ["", "@", "opus@huge", "opus; rm -rf /", "--dangerously-skip-permissions", "a b"]) assert.equal(isClaudeTaskModel(m), false, m);
});
