/**
 * R184: the second part of claude-plugin-store.ts (hashes, ids and the plugin store), recorded for
 * apps/kesherd/crates/kesher-core/tests/claude_plugin_store_2.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again.
 * A made-up git, server list and sealing; no network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudePluginStore, fillUserConfig, hooksHash, mcpHash, pluginMcpId, type GitRun } from "./claude-plugin-store.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Repos = Record<string, { commit: string; files: Record<string, string> }>;

const PLUGIN = {
  ".claude-plugin/plugin.json": JSON.stringify({
    name: "kit",
    version: "1.0.0",
    description: "made-up",
    author: "A",
    dependencies: ["base"],
    userConfig: { dir: { type: "directory", title: "Folder" }, key: { type: "string", title: "מפתח", required: true, sensitive: true }, word: { type: "string", title: "Word" } },
  }),
  "commands/go.md": "Go",
  "agents/a.md": "---\nname: a\ndescription: An agent\n---\nDo.",
  "hooks/hooks.json": JSON.stringify({ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo ${user_config.word} ${user_config.dir}" }, { type: "prompt", prompt: "ok?" }] }], Stop: [{ hooks: [{ type: "command", command: "B_x" }, { type: "command", command: "a-x" }] }] }),
  ".mcp.json": JSON.stringify({ local: { command: "${CLAUDE_PLUGIN_ROOT}/run", args: ["${user_config.key}"], env: { b_x: "1", B: "${user_config.word}", a: "2" } }, web: { url: "https://example.invalid/${user_config.word}", headers: { K: "${user_config.key}" } } }),
};
const REPOS: Repos = {
  "https://github.com/made/kit.git": { commit: "a".repeat(40), files: PLUGIN },
  "https://github.com/made/market.git": {
    commit: "b".repeat(40),
    files: {
      ".claude-plugin/marketplace.json": JSON.stringify({ name: "made", owner: { name: "Someone" }, plugins: [{ name: "base", source: "./base" }, { name: "kit", version: "2.0.0", source: "./kit", dependencies: ["base"] }, { name: "far", source: { source: "github", repo: "made/kit", sha: "c".repeat(40) }, description: "far" }, { name: "odd", source: { source: "npm" } }] }),
      "base/commands/base.md": "Base",
      "kit/commands/go.md": "Market go",
      "kit/.claude-plugin/plugin.json": JSON.stringify({ name: "kit", version: "1.5.0" }),
    },
  },
};
const URL_MARKET = JSON.stringify({ name: "flat", plugins: [{ name: "x", source: "./x" }, { name: "kit2", source: { source: "url", url: "https://github.com/made/kit.git" }, skills: ["./s"], commands: { c: { content: "C" } } }] });

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const add = (op: string, input: unknown, result: unknown) => out.push({ op, in: input, out: result ?? null });
  add("repos", null, REPOS);
  add("urlMarket", null, URL_MARKET);
  const hooks = [
    [],
    [{ event: "Stop", command: "b", timeoutMs: 1 }, { event: "Stop", command: "B", timeoutMs: 1 }, { event: "Stop", command: "_a", timeoutMs: 1 }, { event: "Stop", command: "a b", timeoutMs: 1 }, { event: "Odd", command: "x", timeoutMs: 1 }],
    [{ event: "PreToolUse", matcher: "Write|Edit", command: "node ./x.js --a=1", timeoutMs: 60000, type: "prompt", agent: true }, { event: "PreToolUse", command: "$HOME/`x`", timeoutMs: 5 }],
  ];
  for (const h of hooks) add("hooksHash", h, hooksHash(h as never));
  const servers = [{}, { b: { transport: "http", url: "https://e.invalid", headers: { z: "1", A: "2" } }, a_b: { transport: "stdio", command: "c" }, "a-b": { transport: "stdio", command: "c", args: ["1"], env: { X: "1", x_y: "2" } }, A: { transport: "stdio" } }];
  for (const s of servers) add("mcpHash", s, mcpHash(s as never));
  for (const [text, raw] of [["a ${user_config.a} ${user_config.b} ${user_config.c} ${user_config.} ${user_config.l}", false], ["a ${user_config.a} ${user_config.b}", true]] as const) add("fill", { text, raw }, fillUserConfig(text, { a: "safe/x y", b: "; rm", l: ["1", "2"] }, raw));
  for (const [p, s] of [["kit", "local"], ["A very long plugin name", "שרת"], ["x", "--y--"]]) add("mcpId", [p, s], pluginMcpId(p!, s!));

  const dir = await mkdtemp(join(tmpdir(), "kesher-cps2-"));
  const store = join(dir, "store");
  const folder = join(dir, "base");
  const calls: unknown[] = [];
  const host = { upsert: async (c: unknown) => void calls.push(c), remove: async (id: string) => void calls.push({ removed: id }) };
  let head = "";
  const git: GitRun = async (args, cwd) => {
    const write = async (to: string, url: string) => {
      const repo = REPOS[url];
      if (!repo) throw new Error("git failed: no such repository");
      head = repo.commit;
      for (const [rel, text] of Object.entries(repo.files)) {
        await mkdir(dirname(join(to, rel)), { recursive: true });
        await writeFile(join(to, rel), text);
      }
    };
    if (args[0] === "clone") await write(args.at(-1)!, args.at(-2)!);
    if (args[0] === "fetch") await write(cwd!, args.at(-2)!);
    return args[0] === "rev-parse" ? `${head}\n` : "";
  };
  const fetcher = (async () => new Response(URL_MARKET)) as typeof fetch;
  const seal = { seal: (t: string) => `sealed:${t}`, unseal: (t: string) => (t.startsWith("sealed:") ? t.slice(7) : undefined) };
  const s = new ClaudePluginStore(store, host, git, fetcher, seal);
  const clean = (x: unknown) =>
    JSON.parse(
      JSON.stringify(x ?? null)
        .replaceAll(JSON.stringify(dir).slice(1, -1), "{DIR}")
        .replaceAll("\\\\", "/")
        .replace(/"(installedAt|addedAt)":"[^"]*"/g, '"$1":"{AT}"'),
    );
  const step = async (op: string, input: unknown, run: () => unknown) => {
    const result = await Promise.resolve()
      .then(run)
      .then(
        (value) => ({ value }),
        (e: Error) => ({ error: e.message }),
      );
    add(op, input, clean({ ...result, calls: calls.splice(0) }));
    return (result as { value?: { hooksHash: string; mcpHash: string } }).value;
  };
  const server = (id: string) => ({ id: "i", name: "n", transport: "stdio" as const, command: "plugin", args: [], env: {}, enabled: true, managed: { kind: "plugin" as const, id } });
  try {
    await mkdir(join(folder, "commands"), { recursive: true });
    await writeFile(join(folder, "commands", "base.md"), "Base");
    await step("installFolder", "base", () => s.installFolder(folder));
    await step("installFolder", "gone", () => s.installFolder(join(dir, "gone")));
    const kit = (await step("installGit", ["made/kit", {}], () => s.installGit("made/kit")))!;
    await step("installGit", ["not an address", {}], () => s.installGit("not an address"));
    await step("hookCommands", null, () => s.hookCommands());
    await step("resolve", "kit:local", () => s.resolve(server("kit:local")));
    await step("approveHooks", ["kit", "wrong"], () => s.approveHooks("kit", "wrong"));
    await step("approveHooks", ["kit", kit.hooksHash], () => s.approveHooks("kit", kit.hooksHash));
    await step("approveMcp", ["kit", kit.mcpHash], () => s.approveMcp("kit", kit.mcpHash));
    await step("resolve", "kit:local", () => s.resolve(server("kit:local")));
    await step("configure", ["kit", { key: "k k", word: "safe", dir: "/made" }], () => s.configure("kit", { key: "k k", word: "safe", dir: "/made" }));
    await step("configure", ["kit", { key: "••••", word: "; bad", dir: "/made" }], () => s.configure("kit", { key: "••••", word: "; bad", dir: "/made" }));
    await step("hookCommands", null, () => s.hookCommands());
    await step("resolve", "kit:local", () => s.resolve(server("kit:local")));
    await step("resolve", "kit:web", () => s.resolve({ ...server("kit:web"), transport: "http" as never }));
    await step("addMarketplace", "made/market", () => s.addMarketplace(" made/market "));
    await step("addMarketplace", "https://example.invalid/marketplace.json", () => s.addMarketplace("https://example.invalid/marketplace.json"));
    await step("addMarketplace", "nope", () => s.addMarketplace("nope"));
    await step("marketplaces", null, () => s.marketplaces());
    await step("setSkipped", ["kit", "2.0.0"], () => s.setSkipped("kit", "2.0.0"));
    await step("installFromMarketplace", ["made", "kit"], () => s.installFromMarketplace("made", "kit"));
    await step("installFromMarketplace", ["flat", "x"], () => s.installFromMarketplace("flat", "x"));
    await step("installFromMarketplace", ["made", "far"], () => s.installFromMarketplace("made", "far"));
    await step("update", "kit", () => s.update("kit"));
    await step("update", "base", () => s.update("base"));
    await step("setPinned", ["kit", true], () => s.setPinned("kit", true));
    await step("update", "kit", () => s.update("kit"));
    await step("setNetwork", ["kit", true], () => s.setNetwork("kit", true));
    await step("setEnabled", ["kit", false], () => s.setEnabled("kit", false));
    await step("revokeHooks", "kit", () => s.revokeHooks("kit"));
    await step("revokeMcp", "kit", () => s.revokeMcp("kit"));
    await step("list", null, () => s.list());
    await step("skillRoots", null, () => s.skillRoots());
    await step("commands", null, () => s.commands());
    await step("agents", null, () => s.agents());
    await step("removeMarketplace", "flat", () => s.removeMarketplace("flat"));
    await step("uninstall", "kit", () => s.uninstall("kit"));
    await step("uninstall", "../x", () => s.uninstall("../x"));
    await step("state", null, async () => JSON.parse(await readFile(join(store, "state.json"), "utf8")));
    await step("reopened", null, () => new ClaudePluginStore(store, host, git, fetcher, seal).list());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return out;
}

test("claude-plugin-store.ts gives what was recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("claude_plugin_store_2", now);
  assert.deepEqual(readGolden("claude_plugin_store_2").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
