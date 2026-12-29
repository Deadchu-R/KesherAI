/**
 * The extension and plugin lists stay in the app (docs/KESHERD.md, "The extension and plugin lists stay in the app"):
 * they are built from what the app has loaded, and kesherd answers none of their routes.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { ClaudePluginStore } from "./claude-plugin-store.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { extensionRoutes } from "./routes/extensions.js";
import type { KesherServices } from "./services.js";
import { stopChild } from "./test-utils.js";

const hooks = (command: string) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] } });

/** A data folder with one installed plugin and one added marketplace that lists it in a newer version. */
async function installed(dir: string) {
  const store = join(dir, "claude-plugins");
  const plugin = join(store, "plugins", "demo");
  await mkdir(join(plugin, ".claude-plugin"), { recursive: true });
  await mkdir(join(plugin, "hooks"), { recursive: true });
  await mkdir(join(store, "marketplaces", "shop"), { recursive: true });
  await writeFile(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  await writeFile(join(plugin, "hooks", "hooks.json"), hooks("echo shown"));
  const state = { plugins: { demo: { enabled: true, source: plugin, installedAt: "2030-01-01T00:00:00.000Z" } }, marketplaces: [{ name: "shop", kind: "url", where: "https://example.invalid/marketplace.json", addedAt: "2030-01-01T00:00:00.000Z" }] };
  await writeFile(join(store, "state.json"), JSON.stringify(state));
  await writeFile(join(store, "marketplaces", "shop", "marketplace.json"), JSON.stringify({ name: "shop", plugins: [{ name: "demo", version: "2.0.0", source: { kind: "path", path: "demo" } }] }));
  return { store, plugin };
}

test("the plugin list, its approval hashes and the marketplace flags come from what the app loaded", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-extlists-"));
  const { store, plugin } = await installed(dir);
  const app = Fastify();
  const claudePlugins = new ClaudePluginStore(store, { upsert: async () => undefined, remove: async () => undefined } as never);
  await extensionRoutes(app, { claudePlugins } as unknown as KesherServices);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const read = async () => (await app.inject("/api/claude-plugins")).json();
  const first = await read();
  assert.equal(first.plugins[0].hooks, "needs-approval");
  assert.equal(first.plugins[0].adds.hooks[0].command, "echo shown");
  assert.equal(first.marketplaces[0].plugins[0].update, true);
  // What was loaded is what would run: a later change on disk reaches neither the list nor the hash the card sends.
  await writeFile(join(plugin, "hooks", "hooks.json"), hooks("echo changed"));
  await writeFile(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "2.0.0" }));
  assert.deepEqual(await read(), first);
});

test("kesherd answers no extension or plugin list", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-extlists-"));
  const data = join(dir, "kesherd");
  await mkdir(data);
  await installed(dir);
  await mkdir(join(dir, "plugin-data", "demo", "storage"), { recursive: true });
  await writeFile(join(dir, "plugin-data", "demo", "storage", "k.json"), "1");
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const token = "test-token-0123456789";
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", data], { env: { ...process.env, KESHERD_TOKEN: token }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const o = { enabled: true, target: { url, token } };
  // A plugin page's saved value is moved: proof that this kesherd does answer this data folder.
  assert.ok(await askKesherdRoute("/api/plugins/demo/storage/k", dir, o));
  const lists = ["/api/extensions", "/api/extensions/sync", "/api/connector-compat", "/api/claude-plugins", "/api/claude-import", "/api/plugins/ui", "/api/plugins/store", "/api/plugins/catalog", "/api/plugins/preview?source=a/b"];
  for (const path of lists) assert.equal(await askKesherdRoute(path, dir, o), undefined, path);
});
