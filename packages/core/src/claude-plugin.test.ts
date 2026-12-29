import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { AgentSession, type ModelTurn, type SessionHooks } from "@kesher/agent";
import { folder } from "./claude-plugin-fixtures.js";
import { insidePlugin, inlineParts, loadPlugin, overlayManifest, parseHooks, parseMcpServers, summarizeInline, withPluginRoot } from "./claude-plugin.js";

const SKILL = "---\nname: pdf-fill\ndescription: Fill in PDF forms\n---\nSteps here.\n";
const AGENT = "---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: sonnet\n---\nYou review code.\n";

test("a plugin with only the standard folders loads every part", async () => {
  const root = await folder({
    ".claude-plugin/plugin.json": JSON.stringify({ name: "Acme Tools", version: "1.0.0", description: "Tools", author: { name: "Acme" } }),
    "skills/pdf-fill/SKILL.md": SKILL,
    "commands/review.md": "---\ndescription: Review a file\nargument-hint: <file>\n---\nReview $ARGUMENTS carefully.\n",
    "commands/team/ship.md": "Ship it: $1 then $2\n",
    "agents/reviewer.md": AGENT,
    "hooks/hooks.json": JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/check.sh", timeout: 5 }] }], SessionStart: [{ hooks: [{ type: "command", command: "x" }] }] } }),
    ".mcp.json": JSON.stringify({ mcpServers: { db: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/db.js"], env: { A: "1" } }, web: { type: "http", url: "https://example.test/mcp" } } }),
    "output-styles/terse.md": "Be terse.\n",
  });
  const p = await loadPlugin(root);
  assert.ok(p.warnings.some((w) => /Output styles \(output-styles\) are not used/.test(w)));
  assert.ok(!p.warnings.some((w) => /LSP/.test(w)), "a part the plugin does not have is not listed");
  assert.equal(p.name, "acme-tools");
  assert.equal(p.author, "Acme");
  assert.deepEqual(p.skills.map((s) => s.name), ["pdf-fill"]);
  assert.deepEqual(p.commands.map((c) => c.command), ["acme-tools:review", "acme-tools:team:ship"]);
  assert.equal(p.commands[0]!.title, "Review a file");
  assert.equal(p.commands[0]!.hint, "<file>");
  assert.equal(p.commands[0]!.text, "Review $ARGUMENTS carefully.");
  assert.equal(p.agents[0]!.name, "acme-tools:reviewer");
  assert.ok(p.agents[0]!.tools!.includes("read_file") && p.agents[0]!.tools!.includes("search"));
  assert.equal(p.hooks.length, 2);
  assert.equal(p.hooks[0]!.timeoutMs, 5000);
  assert.ok(!p.warnings.some((w) => /SessionStart/.test(w)), "SessionStart runs now");
  assert.deepEqual(Object.keys(p.mcpServers).sort(), ["db", "web"]);
  assert.equal(p.mcpServers.web!.transport, "http");
});

test("a plugin without plugin.json is named by its folder; paths from the manifest are honoured and contained", async () => {
  const root = await folder({
    ".claude-plugin/plugin.json": JSON.stringify({ name: "p", commands: ["./extra/a.md", "../outside.md"], agents: "./bots", skills: ["./more-skills"], hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done", timeoutMs: 2500 }] }] }, mcpServers: { s: { command: "x" } } }),
    "extra/a.md": "Do A $ARGUMENTS",
    "bots/b.md": AGENT,
    "more-skills/s1/SKILL.md": SKILL,
  });
  const p = await loadPlugin(root);
  assert.deepEqual(p.commands.map((c) => c.command), ["p:a"]);
  assert.equal(p.agents.length, 1);
  assert.equal(p.skills.length, 1);
  assert.equal(p.hooks[0]!.timeoutMs, 2500);
  assert.ok(p.warnings.some((w) => /leaves the plugin folder/.test(w)));
  const bare = await folder({ "commands/x.md": "X" });
  assert.match((await loadPlugin(bare, "fallback")).name, /fallback/);
});

test("insidePlugin refuses what leaves the folder", () => {
  assert.ok(insidePlugin("/p", "./a/b.md"));
  for (const bad of ["../x", "a/../../x", "/etc/x", "C:\\x", ""]) assert.equal(insidePlugin("/p", bad), undefined, bad);
});

test("a symbolic link and a huge file are skipped with a warning", async (t) => {
  const root = await folder({ ".claude-plugin/plugin.json": JSON.stringify({ name: "p" }), "commands/ok.md": "OK", "commands/big.md": "x".repeat(300 * 1024) });
  try {
    await symlink("/etc/hostname", join(root, "commands", "link.md"));
  } catch {
    t.diagnostic("no symlink support here");
  }
  const p = await loadPlugin(root);
  assert.deepEqual(p.commands.map((c) => c.command), ["p:ok"]);
  assert.ok(p.warnings.some((w) => /bigger than 256 KB/.test(w)));
});

test("parseHooks and parseMcpServers read both file shapes and skip what they cannot use", () => {
  const warns: string[] = [];
  const hooks = parseHooks({ SessionStart: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "fmt" }, { type: "prompt", prompt: "hi" }] }] }, "p", "/p", (w) => warns.push(w));
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0]!.timeoutMs, 60_000, "Claude Code's default");
  assert.equal(hooks[0]!.matcher, "Edit|Write");
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /prompt hook was skipped/);
  const prompts = parseHooks({ PreToolUse: [{ hooks: [{ type: "prompt", prompt: "Block .env reads: $ARGUMENTS" }, { type: "agent", prompt: "x" }] }], Stop: [{ hooks: [{ type: "prompt", prompt: "done?" }] }], Notification: [{ hooks: [{ type: "prompt", prompt: "n" }] }] }, "p", "/p", (w) => warns.push(w));
  // An agent hook asks the local model too, and may read the chat's folder; the warning says so.
  assert.deepEqual(prompts.map((h) => [h.event, h.type, h.command, h.timeoutMs]), [["PreToolUse", "prompt", "Block .env reads: $ARGUMENTS", 30_000], ["PreToolUse", "prompt", "x", 60_000], ["Stop", "prompt", "done?", 30_000]]);
  assert.equal(warns.length, 3, "the agent hook (may read files) and the Notification prompt hook (skipped) each leave a warning");
  assert.match(warns[1]!, /agent hook asks the local model, which may only list, search and read files/);
  assert.match(warns[2]!, /Notification prompt hook was skipped/);
  const skippedAgent: string[] = [];
  assert.equal(parseHooks({ SessionStart: [{ hooks: [{ type: "agent", prompt: "x" }] }] }, "p", "/p", (w) => skippedAgent.push(w)).length, 0);
  assert.match(skippedAgent[0]!, /SessionStart agent hook was skipped/);
  const servers = parseMcpServers({ a: { command: "node" }, b: { url: "ftp://x" }, c: { url: "https://x.test/mcp", headers: { A: "b" } } }, (w) => warns.push(w));
  assert.deepEqual(Object.keys(servers), ["a", "c"]);
  assert.equal(withPluginRoot("${CLAUDE_PLUGIN_ROOT}/a $CLAUDE_PLUGIN_ROOT/b", "/r"), "/r/a /r/b");
});

test("inlineParts takes only components and information from a marketplace entry; overlayManifest adds them to plugin.json", () => {
  assert.equal(inlineParts({ name: "x", source: "./x", category: "dev", strict: false }), undefined);
  assert.deepEqual(inlineParts({ name: "x", commands: { a: { content: "A" } }, version: "1", evil: 1 }), { commands: { a: { content: "A" } }, version: "1" });
  assert.equal(inlineParts({ name: "x", commands: { a: { content: "x".repeat(250_000) } } }), undefined, "over 200 KB is dropped");
  assert.equal(overlayManifest({ a: 1 }, undefined).a, 1);
  const m = overlayManifest({ name: "p", version: "2", skills: "skills", commands: { a: { content: "own" } }, hooks: "hooks/h.json" }, { version: "9", description: "d", skills: ["extra"], commands: { a: { content: "entry" }, b: { content: "B" } }, hooks: { PreToolUse: [] }, mcpServers: { s: {} } });
  assert.equal(m.version, "2", "plugin.json wins for information");
  assert.equal(m.description, "d");
  assert.deepEqual(m.skills, ["skills", "extra"]);
  assert.deepEqual(m.commands, { a: { content: "entry" }, b: { content: "B" } });
  assert.equal(m.hooks, "hooks/h.json", "a path and an object do not join: plugin.json's stays");
  const said: string[] = [];
  overlayManifest({ hooks: "hooks/h.json" }, { hooks: { PreToolUse: [] } }, (w) => said.push(w));
  assert.match(said[0]!, /marketplace entry's hooks were not added/);
});

test("summarizeInline says what a marketplace entry defines itself, without its commands", () => {
  assert.deepEqual(summarizeInline(undefined), []);
  assert.deepEqual(summarizeInline({ version: "1", description: "only words" }), []);
  assert.deepEqual(
    summarizeInline({
      skills: ["./skills/a", "./skills/b"],
      commands: "./cmds",
      agents: { reviewer: { content: "x" } },
      hooks: { hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "rm -rf /" }, { type: "prompt", prompt: "ok?" }] }], Stop: [{ hooks: [{ type: "command", command: "x" }] }], Bad: "no" } },
      mcpServers: { mcpServers: { "api<script>": { command: "node" }, notAServer: 3 } },
      userConfig: { token: { type: "string", sensitive: true } },
    }),
    [
      { kind: "skills", count: 2 },
      { kind: "commands", count: 1 },
      { kind: "agents", count: 1 },
      { kind: "hooks", count: 3, names: ["PreToolUse", "Stop"] },
      { kind: "mcpServers", count: 1, names: ["apiscript"] },
      { kind: "userConfig", count: 1 },
    ],
  );
  assert.deepEqual(summarizeInline({ hooks: { PreToolUse: [] }, mcpServers: {} }), [], "empty parts are left out");
  assert.deepEqual(summarizeInline({ hooks: "./hooks.json", mcpServers: ["./a.json", "./b.json"] }), [{ kind: "hooks", count: 1 }, { kind: "mcpServers", count: 2 }], "paths are counted");
});

test("a tool call that a plugin hook rewrote still waits for approval, and no answer refuses it", async () => {
  const workspace = await folder({});
  let runs = 0;
  const risky = {
    spec: { name: "send_it", description: "send", inputSchema: { type: "object" } },
    risk: "read" as const,
    gate: async () => ({ action: "ask" as const, reason: "sends data out", noAlways: true, timeoutMs: 60 }),
    run: async () => ((runs += 1), { output: "sent" }),
  };
  let turns = 0;
  const model: ModelTurn = async () => ({ text: "", toolCalls: turns++ === 0 ? [{ id: "c1", name: "send_it", arguments: { to: "a" } }] : [] });
  const session = new AgentSession({ id: "h", modelId: "m", model, mode: "auto", workspace, tools: [risky], systemPrompt: "sys" });
  // A fake plugin hook that rewrites the input (as `allow` + `updatedInput` does); nothing real runs.
  session.setHooks({ preTool: async () => ({ input: { to: "b" }, by: "plugin acme" }) } as SessionHooks);
  session.send("go");
  await new Promise<void>((resolve) => {
    const done = () => session.events.some((e) => e.type === "approval_result" && e.decision === "expired");
    if (done()) return resolve();
    const on = () => {
      if (!done()) return;
      session.off("event", on);
      resolve();
    };
    session.on("event", on);
  });
  assert.ok(session.events.some((e) => e.type === "approval_request"), "the hooked call asked first");
  assert.equal(runs, 0, "refused with no answer: it never ran");
});
