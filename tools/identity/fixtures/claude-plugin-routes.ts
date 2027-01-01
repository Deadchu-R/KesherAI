/**
 * The `/api/claude-plugins…` routes of routes/extensions.ts, recorded for
 * apps/kesherd/crates/kesher-core/tests/claude_plugin_routes.rs. Made-up data; a fake git, server list and sealing;
 * no program runs and nothing reaches the network.
 *
 * Writes `claude_plugin_routes.jsonl`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/claude-plugin-routes.ts`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudePluginStore, hooksHash, mcpHash, type GitRun } from "../../../packages/core/src/claude-plugin-store.js";
import { loadPlugin } from "../../../packages/core/src/claude-plugin.js";
import { extensionRoutes } from "../../../packages/core/src/routes/extensions.js";
import { writeGolden } from "../golden.mjs";

const Fastify = createRequire(new URL("../../../packages/core/package.json", import.meta.url))("fastify");

const FILES: Record<string, string> = {
  ".claude-plugin/plugin.json": JSON.stringify({ name: "kit", version: "1.0.0", userConfig: { key: { type: "string", title: "Key", sensitive: true, required: true }, count: { type: "number", title: "Count", max: 5 } } }),
  "commands/go.md": "Go",
  "hooks/hooks.json": JSON.stringify({ Stop: [{ hooks: [{ type: "command", command: "made-up" }] }] }),
  ".mcp.json": JSON.stringify({ web: { url: "https://example.invalid/x" } }),
};
const MARKET: Record<string, string> = {
  ".claude-plugin/marketplace.json": JSON.stringify({ name: "made", plugins: [{ name: "base", source: "./base" }] }),
  "base/commands/base.md": "Base",
};
const REPOS: Record<string, Record<string, string>> = { "https://github.com/made/kit.git": FILES, "https://github.com/made/market.git": MARKET };

const dir = await mkdtemp(join(tmpdir(), "kesher-cpr-"));
const write = async (root: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    const path = join(root, ...rel.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
};
await write(join(dir, "kit"), FILES);
const hash = (await loadPlugin(join(dir, "kit"), "kit")) as Awaited<ReturnType<typeof loadPlugin>>;

const git: GitRun = async (args, cwd) => {
  if (args[0] === "clone") {
    const files = REPOS[args.at(-2)!];
    if (!files) throw new (await import("../../../packages/core/src/claude-plugin-store.js")).PluginError("git failed: no such repository");
    await write(args.at(-1)!, files);
  }
  void cwd;
  return args[0] === "rev-parse" ? `${"a".repeat(40)}\n` : "";
};
const host = { upsert: async () => undefined, remove: async () => undefined };
const seal = { seal: (t: string) => `sealed:${t}`, unseal: (t: string) => t.slice(7) };
const app = Fastify();
const claudePlugins = new ClaudePluginStore(join(dir, "store"), host, git, fetch, seal);
await extensionRoutes(app, { claudePlugins } as never);

const cases: unknown[] = [{ repos: REPOS }];
const call = async (method: string, url: string, body?: unknown, local = true) => {
  const res = await app.inject({ method, url, remoteAddress: local ? "127.0.0.1" : "192.0.2.7", headers: { host: "127.0.0.1" }, ...(body === undefined ? {} : { payload: body as object }) });
  const out = res.body.split(JSON.stringify(dir).slice(1, -1)).join("{DIR}").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "{AT}");
  cases.push({ method, url, body: body ?? null, local, status: res.statusCode, out: JSON.parse(out) });
};
const p = "/api/claude-plugins";
for (const url of [`${p}/install`, `${p}/kit/enable`, `${p}/kit/network`, `${p}/kit/hooks`, `${p}/kit/pin`, `${p}/kit/update`, `${p}/marketplaces`, `${p}/marketplaces/made/refresh`, `${p}/marketplaces/made/install`]) await call("POST", url, {}, false);
await call("PUT", `${p}/kit/config`, {}, false);
await call("DELETE", `${p}/kit`, undefined, false);
await call("DELETE", `${p}/marketplaces/made`, undefined, false);
await call("GET", p, undefined, false);
await call("POST", `${p}/install`, {});
await call("POST", `${p}/install`, { git: "  ", folder: "  " });
await call("POST", `${p}/install`, { folder: "{DIR}/missing-folder-xyz" });
await call("POST", `${p}/install`, { git: "ftp://nothing" });
await call("POST", `${p}/install`, { git: "made/none" });
await call("POST", `${p}/install`, { git: "made/kit", ref: "main" });
await call("GET", p);
await call("POST", `${p}/kit/network`, { network: "yes" });
await call("POST", `${p}/kit/network`, { network: true });
await call("POST", `${p}/none/network`, { network: true });
await call("POST", `${p}/kit/enable`, { enabled: false });
await call("POST", `${p}/kit/enable`, {});
await call("POST", `${p}/none/enable`, {});
await call("POST", `${p}/kit/hooks`, { hash: "0".repeat(64) });
await call("POST", `${p}/kit/hooks`, { mcpHash: "0".repeat(64) });
await call("POST", `${p}/kit/hooks`, { hash: hooksHash(hash.hooks), mcpHash: mcpHash(hash.mcpServers) });
await call("POST", `${p}/none/hooks`, { hash: "x" });
await call("POST", `${p}/none/hooks`, {});
await call("POST", `${p}/none/hooks`, { approve: false });
await call("GET", p);
await call("POST", `${p}/kit/hooks`, { approve: false });
await call("PUT", `${p}/kit/config`, { values: { key: "made-up", count: 9 } });
await call("PUT", `${p}/kit/config`, { values: { key: "made-up", count: "3" } });
await call("PUT", `${p}/kit/config`, { values: { key: "••••", count: 2 } });
await call("PUT", `${p}/kit/config`, {});
await call("PUT", `${p}/none/config`, {});
await call("POST", `${p}/kit/pin`, {});
await call("POST", `${p}/kit/update`);
await call("POST", `${p}/kit/pin`, { pinned: false });
await call("POST", `${p}/kit/update`);
await call("POST", `${p}/none/update`);
await call("POST", `${p}/none/pin`, {});
await call("POST", `${p}/kit/skip`, {});
await call("POST", `${p}/kit/skip`, { version: "" });
await call("POST", `${p}/kit/skip`, { version: "v".repeat(101) });
await call("POST", `${p}/kit/skip`, { version: "2.0.0" }, false);
await call("POST", `${p}/kit/skip`, { version: null }, false);
await call("POST", `${p}/none/skip`, { version: null });
await call("POST", `${p}/marketplaces`, {});
await call("POST", `${p}/marketplaces`, { source: "made/market" });
await call("POST", `${p}/marketplaces/made/refresh`);
await call("POST", `${p}/marketplaces/none/refresh`);
await call("POST", `${p}/marketplaces/made/install`, {});
await call("POST", `${p}/marketplaces/none/install`, { plugin: "base" });
await call("POST", `${p}/marketplaces/made/install`, { plugin: "base" });
await call("GET", p);
await call("DELETE", `${p}/marketplaces/made`);
await call("DELETE", `${p}/marketplaces/none`);
await call("DELETE", `${p}/kit`);
await call("DELETE", `${p}/base`);
await call("DELETE", `${p}/none`);
await call("DELETE", `${p}/Bad%20Name`);
await call("GET", p);

await app.close();
await rm(dir, { recursive: true, force: true });
writeGolden("claude_plugin_routes", cases);
