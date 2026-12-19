import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { checkAgentFile, MAX_DELEGATION_DEPTH, parseAgentFile, projectAgentProblems, projectAgents } from "./agents.js";
import { withinDelegationDepth } from "./delegate.js";

test("reads a Claude Code agent file, mapping its tools and model", () => {
  const a = parseAgentFile("---\nname: code-reviewer\ndescription: Reviews code after changes\ntools: Read, Grep, Glob, Bash\nmodel: sonnet\n---\nYou are a careful reviewer.\n", "x");
  assert.equal(a?.name, "code-reviewer");
  assert.equal(a?.instructions, "You are a careful reviewer.");
  assert.equal(a?.model, undefined, "Claude's model names mean the chat's model");
  assert.deepEqual(a?.tools, ["read_file", "view_image", "read_document", "search", "find_symbol", "list_files", "code_map", "Bash"]);
  assert.equal(parseAgentFile("no frontmatter", "x"), undefined);
  assert.equal(parseAgentFile("---\nname: a\n---\nbody", "x"), undefined, "needs a description");
});

test("a project's agents: .kesher first, then .claude; the first of a name wins", () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  mkdirSync(join(dir, ".kesher", "agents"), { recursive: true });
  mkdirSync(join(dir, ".claude", "agents"), { recursive: true });
  writeFileSync(join(dir, ".kesher", "agents", "a.md"), "---\nname: Docs\ndescription: d1\nmodel: ollama/qwen3\n---\nmine");
  writeFileSync(join(dir, ".claude", "agents", "b.md"), "---\nname: docs\ndescription: d2\n---\ntheirs");
  writeFileSync(join(dir, ".claude", "agents", "c.md"), "---\ndescription: tests\n---\nrun tests");
  const list = projectAgents(dir);
  assert.deepEqual(list.map((a) => [a.name, a.instructions, a.model ?? ""]), [["Docs", "mine", "ollama/qwen3"], ["c", "run tests", ""]]);
});

test("invalid agent files fail with clear reasons and stay out of the registry", () => {
  assert.match(checkAgentFile("no frontmatter", "x").problems[0]!, /No frontmatter/);
  assert.match(checkAgentFile("---\nname: a\n---\nbody", "x").problems.join(" "), /Missing description/);
  assert.match(checkAgentFile("---\nname: a\ndescription: d\n---\n", "x").problems.join(" "), /No instructions/);
  assert.match(checkAgentFile("---\nname: a\ndescription: d\nmax_delegation_depth: 2\n---\nx", "x").problems.join(" "), /max_delegation_depth is "2"/);
  assert.match(checkAgentFile("---\nname: a\ndescription: d\ntools: Read, Task\n---\nx", "x").problems.join(" "), /cannot start other agents/);
  assert.match(checkAgentFile("---\nname: a\ndescription: d\nmaxTurns: lots\n---\nx", "x").problems.join(" "), /maxTurns/);
  assert.match(checkAgentFile("---\nname: a\nnot a field\ndescription: d\n---\nx", "x").problems.join(" "), /line 3 is not "key: value"/);
  const ok = checkAgentFile("---\nname: a\ndescription: d\nmax_delegation_depth: 1\ntools: Read, Edit\ndisallowedTools: Write, web_fetch\n---\nx", "x");
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.agent?.deniedTools, ["write_file", "web_fetch"]);
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  mkdirSync(join(dir, ".kesher", "agents"), { recursive: true });
  writeFileSync(join(dir, ".kesher", "agents", "bad.md"), "---\nname: bad\n---\nx");
  assert.deepEqual(projectAgents(dir), []);
  assert.deepEqual(projectAgentProblems(dir).map((p) => p.file), [".kesher/agents/bad.md"]);
});

test("the registry hot-reloads: an added, changed or removed file is seen without a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  mkdirSync(join(dir, ".kesher", "agents"), { recursive: true });
  const f = join(dir, ".kesher", "agents", "a.md");
  assert.deepEqual(projectAgents(dir), []);
  writeFileSync(f, "---\nname: a\ndescription: first\n---\nx");
  await new Promise((r) => setTimeout(r, 1_100));
  assert.deepEqual(projectAgents(dir).map((a) => a.description), ["first"]);
  writeFileSync(f, "---\nname: a\ndescription: second, longer\n---\nx");
  await new Promise((r) => setTimeout(r, 1_100));
  assert.deepEqual(projectAgents(dir).map((a) => a.description), ["second, longer"]);
  rmSync(f);
  await new Promise((r) => setTimeout(r, 1_100));
  assert.deepEqual(projectAgents(dir), []);
});

test("delegation stops at depth 1: a helper never gets a tool that starts helpers", () => {
  const t = (name: string) => ({ spec: { name } }) as unknown as AgentTool;
  const kept = withinDelegationDepth(["read_file", "delegate", "helper_wait", "plan_revise", "fanout_synthesize", "deep_research", "ask_member", "search"].map(t));
  assert.deepEqual(kept.map((x) => x.spec.name), ["read_file", "search"]);
  assert.equal(MAX_DELEGATION_DEPTH, 1);
});

test("an agent file with Edit or Write is a worker", () => {
  const a = parseAgentFile("---\nname: fixer\ndescription: fixes bugs\ntools: Read, Edit, Grep\n---\nFix it.", "x");
  assert.equal(a?.write, true);
  assert.ok(a?.tools?.includes("edit_file"));
  assert.equal(parseAgentFile("---\nname: r\ndescription: reads\ntools: Read\n---\nRead.", "x")?.write, undefined);
});

test("frontmatter: model tiers, background and steps; a saved file reads back the same", async () => {
  const { agentFileText, builtinHelpers } = await import("./agents.js");
  const a = parseAgentFile("---\nname: design-check\ndescription: checks screens\nmodel: small\nbackground: true\nmaxTurns: 12\nmaxMinutes: 5\n---\nCheck it.", "x");
  assert.deepEqual([a?.tier, a?.model, a?.background, a?.maxTurns, a?.maxMinutes], ["small", undefined, true, 12, 5]);
  assert.equal(parseAgentFile("---\nname: h\ndescription: d\nmodel: haiku\n---\nx", "x")?.tier, "small");
  const text = agentFileText({ name: "design-check", description: "checks\nscreens", instructions: "Check it.", tools: ["read_file", "search"], tier: "auto", background: true, maxTurns: 12 });
  assert.match(text, /^---\nname: design-check\ndescription: checks screens\ntools: Read, Grep\nmodel: auto\nbackground: true\nmaxTurns: 12\n---\nCheck it.\n$/);
  const back = parseAgentFile(text, "x");
  assert.deepEqual([back?.tier, back?.background, back?.tools], ["auto", true, ["read_file", "view_image", "read_document", "search", "find_symbol"]]);
  assert.deepEqual(builtinHelpers({ build: 12 }).map((b) => [b.kind, b.maxTurns, !!b.write]), [["lookup", 8, false], ["research", 20, false], ["build", 12, true], ["operate", 25, false]]);
});
