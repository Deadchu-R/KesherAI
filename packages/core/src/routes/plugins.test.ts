import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { ProviderRegistry } from "@kesher/providers";
import { PluginHost } from "../plugins.js";
import { KesherConfigSchema } from "../config.js";
import type { KesherServices } from "../services.js";
import { pluginRoutes } from "./plugins.js";

test("a plugin page gets 'wasm-unsafe-eval' in its CSP only when the plugin ships a .wasm file", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-plugin-csp-"));
  for (const [id, wasm] of [["plain", false], ["with-wasm", true]] as const) {
    const dir = join(root, id);
    await mkdir(join(dir, "ui", "lib"), { recursive: true });
    await writeFile(join(dir, "ui", "page.html"), "<p>hi</p>");
    if (wasm) await writeFile(join(dir, "ui", "lib", "m.wasm"), Buffer.from([0, 0x61, 0x73, 0x6d]));
    await writeFile(join(dir, "kesher-plugin.json"), JSON.stringify({ id, name: id, version: "1.0.0", kesher: { apiVersion: 1 }, ui: { pages: [{ id: "p", title: "P", file: "ui/page.html" }] } }));
  }
  const host = new PluginHost(new ProviderRegistry(), KesherConfigSchema.parse({}), root);
  await host.loadAll([root]);
  const app = Fastify();
  await pluginRoutes(app, { plugins: host } as unknown as KesherServices);
  const csp = async (id: string): Promise<string> => {
    const res = await app.inject({ url: `/api/plugin-files/key/${id}/ui/page.html` });
    assert.equal(res.statusCode, 200);
    return String(res.headers["content-security-policy"]);
  };
  assert.doesNotMatch(await csp("plain"), /wasm-unsafe-eval/);
  assert.match(await csp("with-wasm"), /'wasm-unsafe-eval'/);
});
