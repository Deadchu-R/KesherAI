import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { importFromClaude, scanClaude, type ImportDeps } from "./claude-import.js";
import { ClaudePluginStore, type GitRun } from "./claude-plugin-store.js";
import { ExtensionStore } from "./mcpb.js";
import { McpManager, type McpServerConfig } from "./mcp.js";
import { Personas } from "./personas.js";
import { Prompts } from "./prompts.js";

const put = async (root: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
};

const MANIFEST = (userConfig: Record<string, unknown>) => JSON.stringify({ manifest_version: "0.2", name: "notes-ext", version: "0.3.0", description: "Notes", server: { type: "node", entry_point: "server/index.js", mcp_config: { command: "node", args: ["${__dirname}/server/index.js"], env: { TOKEN: "${user_config.token}" } } }, user_config: userConfig });

/** A home folder with what Claude Desktop and Claude Code leave behind, and KesherAI's stores in a temp folder. */
async function world(userConfig: Record<string, unknown> = { token: { type: "string", title: "Token", sensitive: true, required: true }, folder: { type: "directory", title: "Folder" } }) {
  const home = await mkdtemp(join(tmpdir(), "kesher-home-"));
  const data = await mkdtemp(join(tmpdir(), "kesher-data-"));
  const desktop = join(home, "AppData", "Roaming", "Claude");
  await put(home, {
    ".claude/skills/pdf-fill/SKILL.md": "---\nname: pdf-fill\ndescription: Fill PDF forms\n---\nSteps\n",
    ".claude/skills/broken/SKILL.md": "no frontmatter",
    ".claude/commands/review.md": "---\ndescription: Review code\n---\nReview $ARGUMENTS\n",
    ".claude/plugins/installed_plugins.json": JSON.stringify({ version: 2, plugins: { "acme@market": [{ scope: "user", installPath: join(home, ".claude/plugins/cache/market/acme/1.0.0"), version: "1.0.0" }] } }),
    ".claude/plugins/known_marketplaces.json": JSON.stringify({ market: { source: { source: "github", repo: "acme/market" } } }),
    ".claude/plugins/cache/market/acme/1.0.0/.claude-plugin/plugin.json": JSON.stringify({ name: "acme", version: "1.0.0" }),
    ".claude/plugins/cache/market/acme/1.0.0/commands/go.md": "Go",
    ".claude/plugins/cache/market/acme/1.0.0/hooks/hooks.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo x" }] }] } }),
    "AppData/Roaming/Claude/claude_desktop_config.json": JSON.stringify({ mcpServers: { linear: { command: "npx", args: ["-y", "mcp-remote", "https://mcp.linear.app/mcp"] }, notes: { command: "node", args: ["notes.js"], env: { KEY: "secret-value" } } } }),
  });
  await put(desktop, {
    "Claude Extensions/ext1/manifest.json": MANIFEST(userConfig),
    "Claude Extensions/ext1/server/index.js": "// server",
    "Claude Extensions Settings/ext1.json": JSON.stringify({ isEnabled: true, userConfig: { token: "keychain-ref", folder: "/notes" } }),
  });
  const repos: Record<string, string> = { "https://github.com/acme/market.git": JSON.stringify({ name: "market", plugins: [{ name: "acme", source: "./acme" }] }) };
  const git: GitRun = async (args) => {
    if (args[0] === "clone") await put(args[args.length - 1]!, { ".claude-plugin/marketplace.json": repos[args[args.length - 2]!]! });
    return args[0] === "rev-parse" ? "abc\n" : "";
  };
  const extServers = new Map<string, McpServerConfig>();
  const host = { upsert: async (c: McpServerConfig) => void extServers.set(c.id, c), remove: async (id: string) => void extServers.delete(id) };
  const seal = { seal: (t: string) => `s:${t}`, unseal: (t: string) => t.slice(2) };
  const deps: ImportDeps = {
    extensions: new ExtensionStore(join(data, "extensions"), host, seal),
    plugins: new ClaudePluginStore(join(data, "claude-plugins"), host, git),
    mcp: new McpManager(join(data, "mcp.json"), join(data, "mcp-auth.json")),
    prompts: new Prompts(join(data, "prompts.json")),
    skillsDir: join(data, "skills"),
    home,
    env: { APPDATA: join(home, "AppData", "Roaming") },
  };
  return { deps, home, data, extServers };
}

test("the scan lists what Claude Desktop and Claude Code left, with no paths and no secrets", async () => {
  const { deps } = await world();
  const items = await scanClaude(deps);
  assert.deepEqual(items.map((i) => i.id).sort(), ["command:review", "connector:linear", "connector:notes", "extension:ext1", "marketplace:market", "plugin:acme", "skill:broken", "skill:pdf-fill"]);
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(by["extension:ext1"]!.expect, "partly");
  assert.equal(by["connector:notes"]!.expect, "partly");
  assert.equal(by["connector:linear"]!.expect, "works");
  assert.ok(items.every((i) => !i.have));
  const text = JSON.stringify(items);
  assert.equal(text.includes("secret-value"), false);
  assert.equal(text.includes(deps.home!), false, "no path from this computer reaches the page");
});

test("importing the chosen items gives a result for each: works, partly (with why) or not (with why)", async () => {
  const { deps, data, extServers } = await world();
  const ids = ["command:review", "connector:linear", "connector:notes", "extension:ext1", "marketplace:market", "plugin:acme", "skill:broken", "skill:pdf-fill", "skill:ghost"];
  const results = Object.fromEntries((await importFromClaude(deps, ids)).map((r) => [r.id, r]));
  assert.equal(results["connector:linear"]!.status, "works");
  assert.equal(results["connector:notes"]!.status, "partly");
  assert.match(results["connector:notes"]!.why!, /turned off/);
  assert.equal(results["extension:ext1"]!.status, "partly", "the secret setting is not copied, so it stays off");
  assert.equal(extServers.get("ext-notes-ext")!.enabled, false);
  assert.equal(results["marketplace:market"]!.status, "works");
  assert.equal(results["plugin:acme"]!.status, "partly");
  assert.match(results["plugin:acme"]!.why!, /hooks and MCP servers do not run until you approve/);
  assert.equal(results["skill:pdf-fill"]!.status, "works");
  assert.equal(results["skill:broken"]!.status, "not");
  assert.equal(results["skill:ghost"]!.status, "not");
  assert.equal(results["command:review"]!.status, "works");
  // What landed where.
  assert.match(await readFile(join(data, "skills", "pdf-fill", "SKILL.md"), "utf8"), /Fill PDF forms/);
  assert.equal((await deps.prompts.list())[0]!.text, "Review $ARGUMENTS");
  assert.equal((await deps.mcp.list()).find((m) => m.id.includes("notes"))!.enabled, false);
  assert.equal(JSON.stringify(deps.mcp.list()).includes("secret-value"), false, "the key was not copied");
  assert.deepEqual((await deps.plugins.list()).map((p) => p.name), ["acme"]);
  const ext = (await deps.extensions.list())[0]!;
  assert.equal(ext.fields.find((f) => f.key === "folder")!.value, "/notes", "a plain setting came along");
  assert.equal(ext.fields.find((f) => f.key === "token")!.has, false, "a secret one did not");
  // Run again: everything is now already there.
  const again = new Map((await scanClaude(deps)).map((i) => [i.id, i.have]));
  for (const id of ["skill:pdf-fill", "command:review", "plugin:acme", "marketplace:market", "extension:ext1"]) assert.equal(again.get(id), true, id);
  assert.equal(again.get("skill:broken"), false);
});

test("an extension without secrets comes in ready, and runs only after the user approves it", async () => {
  const { deps, extServers } = await world({ folder: { type: "directory", title: "Folder" } });
  const [r] = await importFromClaude(deps, ["extension:ext1"]);
  assert.equal(r!.status, "partly");
  assert.match(r!.why ?? "", /approve what it runs/);
  assert.doesNotMatch(r!.why ?? "", /settings/);
  assert.equal(extServers.get("ext-notes-ext")!.enabled, false);
  const [ext] = await deps.extensions.list();
  await deps.extensions.approve(ext!.id, ext!.runHash);
  assert.equal(extServers.get("ext-notes-ext")!.enabled, true);
});

test("an id the page invents imports nothing", async () => {
  const { deps } = await world();
  const [r] = await importFromClaude(deps, ["plugin:../../etc"]);
  assert.equal(r!.status, "not");
  assert.deepEqual(await deps.plugins.list(), []);
});

test("Claude Code's user sub-agents come in as persona agents; what a persona cannot keep is said, and nothing is overwritten", async () => {
  const { deps, home, data } = await world();
  deps.personas = new Personas(join(data, "personas.json"));
  await put(home, {
    ".claude/agents/reviewer.md": "---\nname: reviewer\ndescription: Reviews a diff for bugs\n---\nYou review diffs.\n",
    ".claude/agents/fixer.md": "---\nname: fixer\ndescription: Fixes failing tests\ntools: Read, Edit\nmodel: opus\n---\nFix the tests.\n",
    ".claude/agents/broken.md": "no frontmatter",
  });
  const items = (await scanClaude(deps)).filter((i) => i.kind === "agent");
  assert.deepEqual(items.map((i) => [i.id, i.expect]), [["agent:broken", "partly"], ["agent:fixer", "partly"], ["agent:reviewer", "works"]]);
  assert.match(items[1]!.why!, /its tool list and its model choice are not kept/);
  const results = Object.fromEntries((await importFromClaude(deps, ["agent:reviewer", "agent:fixer", "agent:broken"])).map((r) => [r.id, r]));
  assert.equal(results["agent:reviewer"]!.status, "works");
  assert.equal(results["agent:fixer"]!.status, "partly");
  assert.match(results["agent:fixer"]!.why!, /own copy of the project/);
  assert.equal(results["agent:broken"]!.status, "not");
  const saved = Object.fromEntries((await deps.personas.list()).map((p) => [p.name, p]));
  assert.equal(saved.reviewer!.agentWhen, "Reviews a diff for bugs");
  assert.equal(saved.reviewer!.instructions, "You review diffs.");
  assert.equal(saved.reviewer!.agentWrite, undefined);
  assert.equal(saved.fixer!.agentWrite, true, "Edit in the tools makes it a worker in its own copy");
  // Again: already there, and a second import does not make a copy.
  assert.equal((await scanClaude(deps)).find((i) => i.id === "agent:reviewer")!.have, true);
  const [again] = await importFromClaude(deps, ["agent:reviewer"]);
  assert.equal(again!.status, "not");
  assert.equal((await deps.personas.list()).length, 2);
});

test("without a persona store, sub-agents are not listed", async () => {
  const { deps, home } = await world();
  await put(home, { ".claude/agents/reviewer.md": "---\nname: reviewer\ndescription: Reviews\n---\nBody\n" });
  assert.equal((await scanClaude(deps)).some((i) => i.kind === "agent"), false);
});
