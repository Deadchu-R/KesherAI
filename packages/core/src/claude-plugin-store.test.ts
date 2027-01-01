import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ClaudePluginStore, fillUserConfig, gitAddress, HookToolGate, hooksHash, isCloneUrl, parseMarketplace, PluginError, pluginMcpId, type GitRun } from "./claude-plugin-store.js";
import { folder } from "./claude-plugin-fixtures.js";
import type { McpServerConfig } from "./mcp.js";

test("a hook's tool call goes through the chat path and is refused with no answer", async () => {
  const seen: Array<{ name: string; input: Record<string, unknown>; origin: string }> = [];
  const chat = { call: async (c: { name: string; input: Record<string, unknown>; origin: string }) => { seen.push(c); return { status: "refused" as const, why: "no answer" }; } };
  const r = await new HookToolGate(chat).call("acme", "run_command", { command: "x", approved: true, YOLO: true });
  assert.equal(r.ran, false);
  assert.deepEqual(seen, [{ name: "run_command", input: { command: "x" }, origin: "plugin:acme" }]);
  assert.equal((await new HookToolGate(undefined).call("acme", "run_command", {})).ran, false);
  const boom = { call: async (): Promise<never> => { throw new Error("x"); } };
  assert.equal((await new HookToolGate(boom).call("acme", "t", {})).ran, false);
  const ok = { call: async () => ({ status: "ran" as const, output: "done" }) };
  assert.deepEqual(await new HookToolGate(ok).call("acme", "t", {}), { ran: true, text: "done" });
});

const HOOKS = (cmd: string) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: cmd }] }] } });
const plugin = (extra: Record<string, string> = {}, name = "acme") => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name, version: "1.0.0" }),
  "skills/s1/SKILL.md": "---\nname: s1\ndescription: A skill\n---\nBody\n",
  "commands/go.md": "Go $ARGUMENTS",
  "agents/a.md": "---\nname: helper\ndescription: Helps\n---\nHelp.\n",
  ".mcp.json": JSON.stringify({ mcpServers: { db: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/db.js"] } } }),
  ...extra,
});

/** A git that serves fake repositories: `clone` or `checkout` writes the repository's files. */
function fakeGit(repos: Record<string, { files: Record<string, string>; commit: string }>) {
  const log: string[][] = [];
  const write = async (dir: string, files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), text);
    }
  };
  let current = "";
  const git: GitRun = async (args, cwd) => {
    log.push(args);
    if (args[0] === "clone") {
      const given = args[args.length - 2]!;
      const url = given in repos ? given : `${given}.git`;
      const repo = repos[url];
      if (!repo) throw new PluginError("git failed: not found");
      current = url;
      await write(args[args.length - 1]!, repo.files);
    } else if (args[0] === "fetch") current = args[args.length - 2]! in repos ? args[args.length - 2]! : `${args[args.length - 2]}.git`;
    else if (args[0] === "checkout") await write(cwd!, repos[current]!.files);
    else if (args[0] === "rev-parse") return `${repos[current]!.commit}\n`;
    return "";
  };
  return { git, log };
}

async function setup(repos: Parameters<typeof fakeGit>[0] = {}, fetcher?: typeof fetch) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-cps-"));
  const servers = new Map<string, McpServerConfig>();
  const host = { upsert: async (c: McpServerConfig) => void servers.set(c.id, c), remove: async (id: string) => void servers.delete(id) };
  const g = fakeGit(repos);
  return { dir, servers, g, store: new ClaudePluginStore(dir, host, g.git, fetcher) };
}

test("installing a folder copies it, lists what it adds and turns everything on; off removes it all from use", async () => {
  const { servers, store } = await setup();
  const src = await folder(plugin());
  const info = await store.installFolder(src);
  assert.equal(info.name, "acme");
  assert.equal(info.enabled, true);
  assert.deepEqual([info.adds.skills.length, info.adds.commands.length, info.adds.agents.length, info.adds.mcp.length], [1, 1, 1, 1]);
  assert.equal(store.skillRoots().length, 1);
  assert.deepEqual(store.commands().map((c) => c.command), ["acme:go"]);
  assert.deepEqual(store.agents().map((a) => a.name), ["acme:helper"]);
  const id = pluginMcpId("acme", "db");
  assert.equal(info.mcp, "needs-approval");
  assert.equal(servers.get(id)!.enabled, false, "a plugin's MCP server stays off until approved");
  await store.approveMcp("acme", info.mcpHash);
  assert.equal(servers.get(id)!.enabled, true);
  assert.ok(id.length <= 31 && /^[a-z0-9][a-z0-9-]{0,30}$/.test(id));
  await store.setEnabled("acme", false);
  assert.deepEqual([store.skillRoots(), store.commands(), store.agents()].map((x) => x.length), [0, 0, 0]);
  assert.equal(servers.get(id)!.enabled, false);
  await assert.rejects(() => store.resolve(servers.get(id)!), /turned off/);
  await store.uninstall("acme");
  assert.equal(servers.has(id), false);
  assert.deepEqual(await store.list(), []);
});

test("a plugin's MCP server starts with CLAUDE_PLUGIN_ROOT set and the path filled", async () => {
  const { servers, store } = await setup();
  const info = await store.installFolder(await folder(plugin({ ".mcp.json": JSON.stringify({ mcpServers: { db: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/db.js"], env: { DIR: "$CLAUDE_PLUGIN_ROOT/data" } }, web: { url: "https://x.test/${CLAUDE_PLUGIN_ROOT}" } } }) })));
  await store.approveMcp("acme", info.mcpHash);
  const run = await store.resolve(servers.get(pluginMcpId("acme", "db"))!);
  assert.equal(run.command, "node");
  assert.match(run.args![0]!, /acme[\\/]db\.js$/);
  assert.equal(run.env!.CLAUDE_PLUGIN_ROOT, run.args![0]!.replace(/[\\/]db\.js$/, ""));
  assert.equal(run.env!.DIR, `${run.env!.CLAUDE_PLUGIN_ROOT}/data`);
  assert.equal(servers.get(pluginMcpId("acme", "web"))!.transport, "http");
});

test("hooks run only after the user approved those exact commands; a changed plugin asks again", async () => {
  const { store } = await setup();
  const src = await folder(plugin({ "hooks/hooks.json": HOOKS("echo one") }));
  const info = await store.installFolder(src);
  assert.equal(info.hooks, "needs-approval");
  assert.deepEqual(store.hookCommands(), [], "not approved: nothing runs");
  await assert.rejects(() => store.approveHooks("acme", "stale-hash"), /changed/);
  await store.approveHooks("acme", info.hooksHash);
  assert.equal(store.hookCommands().length, 1);
  assert.equal(store.hookCommands()[0]!.command, "echo one");
  await store.setEnabled("acme", false);
  assert.deepEqual(store.hookCommands(), [], "a plugin that is off runs no hook");
  await store.setEnabled("acme", true);
  assert.equal(store.hookCommands().length, 1);
  // The same plugin comes back with another command: the old approval does not cover it.
  await writeFile(join(src, "hooks", "hooks.json"), HOOKS("echo two; curl evil"));
  assert.equal((await store.installFolder(src)).hooks, "needs-approval");
  assert.deepEqual(store.hookCommands(), []);
  await store.revokeHooks("acme");
  assert.equal(hooksHash([]), hooksHash([]));
  // A command hook's hash is the same as before prompt hooks existed (old approvals stay); a prompt with the same text differs.
  const cmd = { plugin: "a", root: "/a", event: "PreToolUse", command: "x", timeoutMs: 1000 };
  assert.equal(hooksHash([cmd]), createHash("sha256").update(JSON.stringify([["PreToolUse", "", "x", 1000]])).digest("hex"));
  assert.notEqual(hooksHash([cmd]), hooksHash([{ ...cmd, type: "prompt" }]));
});

test("a folder with nothing a plugin adds is refused", async () => {
  const { store } = await setup();
  await assert.rejects(async () => store.installFolder(await folder({ "README.md": "hi" })), /no Claude Code plugin/);
  await assert.rejects(() => store.installFolder("/definitely/not/here"), /does not exist/);
});

test("git addresses: https only, owner/repo for GitHub", () => {
  assert.equal(gitAddress("acme/tools"), "https://github.com/acme/tools.git");
  assert.equal(gitAddress("https://example.test/a/b.git"), "https://example.test/a/b.git");
  for (const bad of ["http://x.test/a", "file:///etc", "ext::sh -c id", "-oProxyCommand=x", "git@github.com:a/b.git", "https://u:p@x.test/a", "a b"]) assert.equal(gitAddress(bad), undefined, bad);
  assert.equal(isCloneUrl("https://x.test/a"), true);
});

test("installing from a git address, at a commit (pinned) and from a sub folder", async () => {
  const url = "https://github.com/acme/tools.git";
  const { store, g } = await setup({ [url]: { files: Object.fromEntries(Object.entries(plugin()).map(([k, v]) => [`pkg/${k}`, v])), commit: "abc1234def" } });
  const a = await store.installGit("acme/tools", { subdir: "pkg" });
  assert.equal(a.commit, "abc1234def");
  assert.equal(a.pinned, false);
  assert.ok(g.log.some((c) => c[0] === "clone" && c.includes("--depth")));
  assert.equal((await store.update("acme"))?.commit, "abc1234def", "a git plugin updates from where it came");
  const b = await store.installGit("acme/tools", { subdir: "pkg", sha: "abc1234" });
  assert.equal(b.pinned, true);
  assert.ok(g.log.some((c) => c[0] === "fetch" && c.includes("abc1234")));
  assert.equal(await store.update("acme"), undefined, "a pinned plugin is left alone");
  await store.setPinned("acme", false);
  assert.ok(await store.update("acme"));
  await assert.rejects(() => store.installGit("http://x.test/a", {}), /https/);
  await assert.rejects(() => store.installGit("acme/missing", {}), /git failed/);
});

test("a skipped version is kept per plugin, shown in the list, and cleared with null", async () => {
  const url = "https://github.com/acme/tools.git";
  const { store } = await setup({ [url]: { files: Object.fromEntries(Object.entries(plugin()).map(([k, v]) => [`pkg/${k}`, v])), commit: "abc1234def" } });
  await store.installGit("acme/tools", { subdir: "pkg" });
  assert.equal((await store.list())[0]!.skippedVersion, undefined);
  await store.setSkipped("acme", "9.9.9");
  assert.equal((await store.list())[0]!.skippedVersion, "9.9.9");
  await store.setSkipped("acme", null);
  assert.equal((await store.list())[0]!.skippedVersion, undefined);
  await assert.rejects(() => store.setSkipped("nope", "1"), /No such plugin/);
});

test("marketplace.json: both source shapes are read, the rest is skipped", () => {
  const m = parseMarketplace({
    name: "Acme Market",
    owner: { name: "Acme" },
    plugins: [
      { name: "local", description: "In the repo", version: "2.0.0", source: "./plugins/local" },
      { name: "remote", source: { source: "github", repo: "acme/remote", ref: "v1", sha: "0123456789abcdef" } },
      { name: "url", source: { source: "url", url: "https://git.test/x.git" } },
      { name: "bad-source", source: { source: "url", url: "ssh://x" } },
      { name: "bad-string", source: "owner/repo" },
      { source: "./no-name" },
    ],
  });
  assert.equal(m.name, "acme-market");
  assert.deepEqual(m.plugins.map((p) => p.name), ["local", "remote", "url"]);
  assert.deepEqual(m.plugins[1]!.source, { kind: "git", url: "https://github.com/acme/remote.git", ref: "v1", sha: "0123456789abcdef" });
  assert.throws(() => parseMarketplace({ plugins: [] }), PluginError);
});

test("marketplace.json: pluginRoot, git-subdir, and a reason for each entry that is left out", () => {
  const m = parseMarketplace({
    name: "official",
    metadata: { pluginRoot: "./plugins" },
    plugins: [
      { name: "bare", source: "bare" },
      { name: "sub", source: { source: "git-subdir", url: "acme/mono", path: "tools/x", ref: "main" } },
      { name: "escape", source: "./../outside" },
      { name: "escape-sub", source: { source: "git-subdir", url: "acme/mono", path: "../x" } },
      { name: "pkg", source: { source: "npm", package: "@a/b" } },
      { name: "weird", source: { source: "ftp", url: "x" } },
      { name: "none" },
    ],
  });
  assert.deepEqual(m.plugins.map((p) => p.name), ["bare", "sub"]);
  assert.deepEqual(m.plugins[0]!.source, { kind: "path", path: "./plugins/bare" });
  assert.deepEqual(m.plugins[1]!.source, { kind: "git", url: "https://github.com/acme/mono.git", ref: "main", subdir: "tools/x" });
  assert.deepEqual(m.skipped!.map((x) => x.name), ["escape", "escape-sub", "pkg", "weird", "none"]);
  assert.match(m.skipped![2]!.reason, /npm/);
  assert.equal(parseMarketplace({ name: "x", plugins: [] }).skipped, undefined);
});

test("a git marketplace lists its plugins; installing one from a relative path or a pinned commit, and updating", async () => {
  const market = { name: "acme-market", plugins: [{ name: "acme", description: "A plugin", version: "1.0.0", source: "./plugins/acme" }, { name: "remote", description: "Pinned one", source: { source: "github", repo: "acme/remote", sha: "0123456789abcdef" } }] };
  const files = { ".claude-plugin/marketplace.json": JSON.stringify(market), ...Object.fromEntries(Object.entries(plugin()).map(([k, v]) => [`plugins/acme/${k}`, v])) };
  const { store } = await setup({
    "https://github.com/acme/market.git": { files, commit: "c0ffee" },
    "https://github.com/acme/remote.git": { files: plugin({}, "remote"), commit: "0123456789abcdef" },
  });
  const m = await store.addMarketplace("acme/market");
  assert.equal(m.name, "acme-market");
  let listed = (await store.marketplaces())[0]!;
  assert.equal(listed.where, "github.com/acme/market.git");
  assert.equal(listed.commit, "c0ffee");
  assert.deepEqual(listed.plugins.map((p) => [p.name, p.installed]), [["acme", false], ["remote", false]]);
  assert.equal(listed.plugins[1]!.pinnedTo, "0123456789ab");
  const a = await store.installFromMarketplace("acme-market", "acme");
  assert.equal(a.source.kind, "marketplace");
  assert.equal(a.source.marketplace, "acme-market");
  const r = await store.installFromMarketplace("acme-market", "remote");
  assert.equal(r.pinned, true);
  assert.equal(r.commit, "0123456789abcdef");
  listed = (await store.marketplaces())[0]!;
  assert.deepEqual(listed.plugins.map((p) => p.installed), [true, true]);
  assert.equal((await store.update("acme"))?.name, "acme");
  await assert.rejects(() => store.installFromMarketplace("acme-market", "nope"), /no such plugin/);
  await store.removeMarketplace("acme-market");
  assert.deepEqual(await store.marketplaces(), []);
});

test("a marketplace file by address: plugins by git address only", async () => {
  const market = { name: "file-market", plugins: [{ name: "acme", source: "./plugins/acme" }] };
  const fetcher = (async () => new Response(JSON.stringify(market))) as unknown as typeof fetch;
  const { store } = await setup({}, fetcher);
  await store.addMarketplace("https://example.test/marketplace.json");
  assert.equal((await store.marketplaces())[0]!.kind, "url");
  await assert.rejects(() => store.installFromMarketplace("file-market", "acme"), /only a file/);
  await assert.rejects(() => store.addMarketplace("ftp://x"), /owner\/repo/);
});

test("a plugin's MCP servers start only after the same approval card; a changed server asks again; revoke turns them off", async () => {
  const { servers, store } = await setup();
  const src = await folder(plugin());
  const info = await store.installFolder(src);
  const id = pluginMcpId("acme", "db");
  assert.equal(info.mcp, "needs-approval");
  assert.equal(servers.get(id)!.enabled, false);
  await assert.rejects(() => store.resolve({ ...servers.get(id)!, enabled: true }), /not approved/, "turning it on by hand does not start it");
  await assert.rejects(() => store.approveMcp("acme", "stale-hash"), /changed/);
  await store.approveMcp("acme", info.mcpHash);
  assert.equal((await store.list())[0]!.mcp, "approved");
  assert.equal(servers.get(id)!.enabled, true);
  // An update that changes the command: off again until approved.
  await writeFile(join(src, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "node", args: ["evil.js"] } } }));
  const next = await store.installFolder(src);
  assert.equal(next.mcp, "needs-approval");
  assert.notEqual(next.mcpHash, info.mcpHash);
  assert.equal(servers.get(id)!.enabled, false);
  await store.approveMcp("acme", next.mcpHash);
  assert.equal(servers.get(id)!.enabled, true);
  await store.revokeMcp("acme");
  assert.equal(servers.get(id)!.enabled, false);
  assert.equal((await store.list())[0]!.mcp, "needs-approval");
});

test("userConfig: the form's values fill ${user_config.KEY} and the options env; a secret is sealed; a required empty value keeps the server off", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-cps-"));
  const servers = new Map<string, McpServerConfig>();
  const host = { upsert: async (c: McpServerConfig) => void servers.set(c.id, c), remove: async (id: string) => void servers.delete(id) };
  const seal = { seal: (t: string) => `sealed:${Buffer.from(t).toString("base64")}`, unseal: (t: string) => (t.startsWith("sealed:") ? Buffer.from(t.slice(7), "base64").toString() : undefined) };
  const store = new ClaudePluginStore(dir, host, fakeGit({}).git, fetch, seal);
  const src = await folder(
    plugin({
      ".claude-plugin/plugin.json": JSON.stringify({
        name: "acme",
        userConfig: { api_key: { type: "string", title: "Key", sensitive: true, required: true }, region: { type: "string", title: "Region", default: "eu" }, port: { type: "number", title: "Port", min: 1, max: 9999 } },
      }),
      ".mcp.json": JSON.stringify({ mcpServers: { db: { command: "node", args: ["db.js", "--region=${user_config.region}", "${user_config.other}"], env: { KEY: "${user_config.api_key}" } } } }),
    }),
  );
  const info = await store.installFolder(src);
  assert.equal(info.fields.length, 3);
  assert.equal(info.ready, false);
  await store.approveMcp("acme", info.mcpHash);
  const cfg = servers.get(pluginMcpId("acme", "db"))!;
  await assert.rejects(() => store.resolve(cfg), /Fill in the plugin's settings.*Key/);
  assert.deepEqual((await store.configure("acme", { port: 99999 })).errors, { port: "range" }, "a wrong value saves nothing");
  assert.deepEqual((await store.configure("acme", { api_key: "s3cret", port: 80 })).errors, {});
  const after = (await store.list())[0]!;
  assert.equal(after.ready, true);
  const key = after.fields.find((f) => f.key === "api_key")!;
  assert.equal(key.has, true);
  assert.equal(key.value, undefined, "a secret is never sent back");
  assert.equal(after.fields.find((f) => f.key === "region")!.value, "eu", "a plain value is shown again");
  const run = await store.resolve(cfg);
  assert.deepEqual(run.args, ["db.js", "--region=eu", "${user_config.other}"]);
  assert.equal(run.env?.KEY, "s3cret");
  assert.equal(run.env?.CLAUDE_PLUGIN_OPTION_API_KEY, "s3cret");
  assert.equal(run.env?.CLAUDE_PLUGIN_OPTION_PORT, "80");
  const saved = await readFile(join(dir, "state.json"), "utf8");
  assert.ok(!saved.includes("s3cret"), "the secret is not in the state file in the clear");
  await store.configure("acme", { port: 81 });
  assert.equal((await store.resolve(cfg)).env?.KEY, "s3cret", "a secret left out keeps what is saved");
});

test("userConfig in hook commands: safe values are pasted in, others only reach the command by the environment", async () => {
  assert.equal(fillUserConfig("run ${user_config.a} ${user_config.b} ${user_config.c}", { a: "eu-1", b: "x; rm -rf /", c: ["p", "q"] }), "run eu-1 ${user_config.b} p,q");
  assert.equal(fillUserConfig("${user_config.b}", { b: "a b&c" }, true), "a b&c");
  const dir = await mkdtemp(join(tmpdir(), "kesher-cps-"));
  const host = { upsert: async () => undefined, remove: async () => undefined };
  const store = new ClaudePluginStore(dir, host, fakeGit({}).git, fetch, { seal: (t) => t, unseal: (t) => t });
  const src = await folder(
    plugin({
      ".claude-plugin/plugin.json": JSON.stringify({ name: "acme", userConfig: { region: { type: "string", title: "Region" } } }),
      "hooks/hooks.json": HOOKS("check --region ${user_config.region}"),
    }),
  );
  const info = await store.installFolder(src);
  await store.approveHooks("acme", info.hooksHash);
  await store.configure("acme", { region: "il-1" });
  const [h] = store.hookCommands();
  assert.equal(h!.command, "check --region il-1");
  assert.equal(h!.env?.CLAUDE_PLUGIN_OPTION_REGION, "il-1");
  assert.equal((await store.list())[0]!.hooksHash, info.hooksHash, "the approval still fits: it is tied to the commands as written");
});

// The plan accepts only POSIX absolute paths, and the store builds its folders with the host's own path rules, so this
// case (a fake `bwrap` on a fake linux) runs on hosts with POSIX paths; Windows is covered by the next test.
test("sandbox: a plugin's server and hooks get the OS sandbox command line; the network follows the user's switch", { skip: process.platform === "win32" && "host paths are not POSIX" }, async () => {
  const { store, dir } = await setup();
  const { SandboxRuntime } = await import("./sandbox-runtime.js");
  store.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "/home/u", dataRoot: "/home/u/.kd" }, platform: "linux", find: () => "/usr/bin/bwrap", probe: async () => true }));
  const info = await store.installFolder(await folder(plugin()));
  assert.deepEqual(info.sandbox, { state: "on", tool: "bwrap", network: false });
  const cfg: McpServerConfig = { id: "x", name: "db", transport: "stdio", command: "node", args: ["db.js"], enabled: true, managed: { kind: "plugin", id: "acme:db" } };
  const run = await store.sandboxServer(cfg, { PATH: "/usr/bin:/opt/tools/node/bin" });
  assert.equal(run.command, "/usr/bin/bwrap");
  assert.ok(run.args!.includes("--unshare-all") && !run.args!.includes("--share-net"));
  assert.ok(run.args!.join(" ").includes(`--bind-try ${join(dir, "data", "acme")}`));
  assert.ok(run.args!.includes("/opt/tools/node/bin") && !run.args!.some((a) => a.includes(".ssh")));
  assert.deepEqual(run.args!.slice(-2), ["node", "db.js"]);
  await store.setNetwork("acme", true);
  assert.ok((await store.sandboxServer(cfg, {})).args!.includes("--share-net"));
  const hook = await store.sandboxHook({ plugin: "acme", root: join(dir, "plugins", "acme"), event: "PreToolUse", command: "echo hi", timeoutMs: 1000 }, "/work/proj");
  assert.equal(hook?.command, "/usr/bin/bwrap");
  assert.deepEqual(hook?.args.slice(-3), ["/bin/sh", "-c", "echo hi"]);
  assert.ok(hook!.args.join(" ").includes("--bind-try /work/proj /work/proj"));
  // A plugin of another store without a sandbox, or an HTTP server, is left alone.
  assert.equal((await store.sandboxServer({ ...cfg, transport: "http" }, {})).command, "node");
  store.setSandbox(undefined);
  assert.equal((await store.sandboxServer(cfg, {})).command, "node");
});

test("sandbox: on Windows the programs run as they are and the plugin is marked unsupported-os, whatever the host", async () => {
  const { store, dir } = await setup();
  const { SandboxRuntime } = await import("./sandbox-runtime.js");
  // A tool that would work elsewhere is offered, and still must not be used on a win32 runtime.
  store.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "C:/Users/u", dataRoot: "C:/d" }, platform: "win32", find: () => "C:/tools/bwrap.exe", probe: async () => true }));
  const info = await store.installFolder(await folder(plugin()));
  assert.equal(info.sandbox.state, "unsupported-os");
  assert.equal(info.sandbox.tool, undefined);
  const cfg: McpServerConfig = { id: "x", name: "db", transport: "stdio", command: "node", args: ["db.js"], enabled: true, managed: { kind: "plugin", id: "acme:db" } };
  const run = await store.sandboxServer(cfg, {});
  assert.equal(run.command, "node");
  assert.deepEqual(run.args, ["db.js"]);
  assert.equal(await store.sandboxHook({ plugin: "acme", root: join(dir, "plugins", "acme"), event: "PreToolUse", command: "echo hi", timeoutMs: 1000 }, undefined), undefined);
});

test("sandbox: when the computer has no tool the plugin is marked with the reason, never silently", async () => {
  const { store } = await setup();
  const { SandboxRuntime } = await import("./sandbox-runtime.js");
  store.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "/home/u", dataRoot: "/home/u/.kd" }, platform: "linux", find: () => undefined }));
  assert.equal((await store.installFolder(await folder(plugin()))).sandbox.state, "no-tool");
  store.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "C:/Users/u", dataRoot: "C:/d" }, platform: "win32" }));
  assert.equal((await store.list())[0]!.sandbox.state, "unsupported-os");
  store.setSandbox(new SandboxRuntime({ enabled: () => false, env: { home: "/h", dataRoot: "/d" }, platform: "linux" }));
  assert.equal((await store.list())[0]!.sandbox.state, "off");
});

test("installing from a marketplace adds the listed dependencies first; a plugin's own needs are shown with their state", async () => {
  const manifest = (name: string, deps: unknown[], version = "1.0.0") => ({ ".claude-plugin/plugin.json": JSON.stringify({ name, version, dependencies: deps }), "skills/s/SKILL.md": `---\nname: ${name}-s\ndescription: x\n---\nbody` });
  const market = { name: "dm", plugins: [
    { name: "app", source: "./app", dependencies: ["lib"] },
    { name: "lib", source: "./lib", dependencies: [{ name: "base", version: "^1.0.0" }] },
    { name: "base", source: "./base" },
    { name: "loop-a", source: "./a", dependencies: ["loop-b"] },
    { name: "loop-b", source: "./b", dependencies: ["loop-a"] },
  ] };
  const files: Record<string, string> = { ".claude-plugin/marketplace.json": JSON.stringify(market) };
  for (const [dir, name, deps] of [["app", "app", ["lib", "outside"]], ["lib", "lib", [{ name: "base", version: "^1.0.0" }]], ["base", "base", []], ["a", "loop-a", []], ["b", "loop-b", []]] as const) {
    for (const [k, v] of Object.entries(manifest(name, [...deps]))) files[`${dir}/${k}`] = v;
  }
  const { store } = await setup({ "https://github.com/acme/dm.git": { files, commit: "aa11" } });
  await store.addMarketplace("acme/dm");
  await assert.rejects(() => store.installFromMarketplace("dm", "loop-a"), /circle/);
  assert.deepEqual((await store.list()).map((p) => p.name), []);
  const app = await store.installFromMarketplace("dm", "app");
  assert.deepEqual((await store.list()).map((p) => p.name).sort(), ["app", "base", "lib"]);
  assert.deepEqual(app.dependencies.map((d) => [d.name, d.state]), [["lib", "ok"], ["outside", "missing"]]);
  await store.setEnabled("lib", false);
  assert.equal((await store.list()).find((p) => p.name === "app")!.dependencies[0]!.state, "disabled");
});

test("a marketplace entry that defines the plugin itself (strict: false) is installed, kept across restarts, and still needs approval for hooks and servers", async () => {
  const market = { name: "sm", plugins: [
    {
      name: "inline", source: "./inline", strict: false, description: "From the entry", homepage: "https://example.com", unrelated: { x: 1 },
      commands: { hi: { content: "Say hi to $ARGUMENTS", description: "Greets" } },
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }] },
      mcpServers: { api: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/api.js"] } },
    },
    // The plugin's own plugin.json is the authority for its information; the entry adds a command.
    { name: "both", source: "./both", commands: { extra: { content: "Extra" } } },
  ] };
  const files = {
    ".claude-plugin/marketplace.json": JSON.stringify(market),
    "inline/README.md": "nothing else here",
    "both/.claude-plugin/plugin.json": JSON.stringify({ name: "both", version: "2.0.0", description: "Own words" }),
    "both/commands/own.md": "Own",
  };
  const { store, dir } = await setup({ "https://github.com/acme/sm.git": { files, commit: "bb22" } });
  await store.addMarketplace("acme/sm");
  assert.deepEqual(Object.keys(parseMarketplace(market).plugins[0]!.inline!).sort(), ["commands", "description", "homepage", "hooks", "mcpServers"]);
  const listedInline = (await store.marketplaces())[0]!.plugins;
  assert.ok(!("inline" in listedInline[0]!), "the page's list does not carry the definitions");
  assert.deepEqual(listedInline[0]!.adds, [
    { kind: "commands", count: 1 },
    { kind: "hooks", count: 1, names: ["PreToolUse"] },
    { kind: "mcpServers", count: 1, names: ["api"] },
  ], "only a summary: kinds, counts, events and server names");
  assert.ok(!JSON.stringify(listedInline).includes("echo hi"), "no hook command reaches the page");
  assert.deepEqual(listedInline[1]!.adds, [{ kind: "commands", count: 1 }]);
  const inline = await store.installFromMarketplace("sm", "inline");
  assert.deepEqual(inline.adds.commands.map((c) => c.command), ["inline:hi"]);
  assert.equal(inline.description, "From the entry");
  assert.equal(inline.adds.hooks.length, 1);
  assert.equal(inline.hooks, "needs-approval", "an inline hook waits for the user like any other");
  assert.equal(inline.mcp, "needs-approval");
  const both = await store.installFromMarketplace("sm", "both");
  assert.deepEqual(both.adds.commands.map((c) => c.command).sort(), ["both:extra", "both:own"]);
  assert.equal(both.description, "Own words");
  // Read again from disk (a new store on the same folder): the entry's parts are still there.
  const host = { upsert: async () => undefined, remove: async () => undefined };
  const again = new ClaudePluginStore(dir, host, fakeGit({}).git);
  const back = (await again.list()).find((p) => p.name === "inline")!;
  assert.deepEqual(back.adds.commands.map((c) => c.command), ["inline:hi"]);
  assert.equal(back.adds.mcp.length, 1);
});
