import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { askKesherdPatch } from "./kesherd-settings.js";
import { cleanBar, cleanWebFilter, settingsView, teamView } from "./routes/library.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Just the services a patch needs, with kesherd on or off. */
function services(enabled: boolean): Pick<KesherServices, "config" | "paths" | "kesherd"> {
  const config = KesherConfigSchema.parse({ kesherd: { enabled, url: "http://127.0.0.1:9" } });
  return { config, paths: { root: "/data" } } as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
}

test("a settings patch: only the keys the route names, in the schema's shape, and nothing while kesherd is off", async (t) => {
  const real = globalThis.fetch;
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    globalThis.fetch = real;
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
  });
  let answer = "";
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    return new Response(answer);
  }) as typeof fetch;
  const ask = (s = services(true)) => askKesherdPatch("/api/chat-bar", { goal: false }, ["chatBar"], s);
  answer = '{"patch":{"chatBar":{"goal":false}}}';
  assert.deepEqual(await ask(), { chatBar: { goal: false } });
  for (const bad of ['{"patch":{"chatBar":{"goal":"no"}}}', '{"patch":{"chatBar":{},"autoReview":true}}', '{"patch":{"autoReview":true}}', "{}", "not json"]) {
    answer = bad;
    assert.equal(await ask(), undefined, bad);
  }
  asked = 0;
  assert.equal(await ask(services(false)), undefined);
  assert.equal(asked, 0);
});

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the settings sections and the chat bar patch: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-settings "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const config = KesherConfigSchema.parse({ browserKey: "planted-secret", remote: { token: "planted-token" }, activeModels: { chat: "m" }, permissions: [{ tool: "run_command", scope: "everywhere", command: "pnpm test", until: "2027-01-01T00:00:00.000Z" }], pins: ["#/images"], shortcuts: [{ id: "a", label: "שלום", href: "#/docs" }], textActions: [{ label: "x", prompt: "y" }], selfWorkDir: "/w", pluginDevFolders: ["/p"], toolCap: 30, chat: { outputFilter: "strict" }, chatBar: { goal: false }, keyboardShortcuts: { send: null }, webFilter: { safeSearch: "strict", blocked: ["a.example"] } });
  await writeFile(join(dir, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  const options = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const read = async (path: string, send?: { method: "PUT"; body: unknown }) => {
    for (let i = 0; ; i++) {
      const text = await askKesherdRoute(path, dir, options, {}, send);
      if (text !== undefined || i >= 50) return text;
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  assert.equal(await read("/api/chat-bar"), JSON.stringify(config.chatBar));
  assert.equal(await read("/api/web-filter"), JSON.stringify(config.webFilter));
  assert.equal(await read("/api/settings/keyboard"), JSON.stringify({ shortcuts: config.keyboardShortcuts, off: config.keyboardOff }));
  // The settings pages: what each route answers from the app's memory.
  const pages: Array<[string, unknown]> = [
    ["/api/permissions", config.permissions],
    ["/api/permissions/auto-review", { on: config.autoReview }],
    ["/api/chat/debate", config.debate],
    ["/api/chat/effort", config.effortCalibration],
    ["/api/model-team", teamView(config)],
    ["/api/settings", settingsView(config)],
    ["/api/pins", { pins: config.pins ?? null }],
    ["/api/shortcuts", { shortcuts: config.shortcuts }],
    ["/api/text-helper/actions", { actions: config.textActions }],
    ["/api/self-work/folder", { folder: config.selfWorkDir ?? null }],
    ["/api/plugins/dev", { folders: config.pluginDevFolders }],
  ];
  for (const [path, app] of pages) assert.equal(await read(path), JSON.stringify(app), path);
  const put = async (path: string, sent: unknown, patch: unknown) => assert.equal(await read(path, { method: "PUT", body: sent }), JSON.stringify({ patch }), path);
  const web = { safeSearch: "off", onion: true, blocked: [" HTTPS://www.Example.COM/a ", "example.com", "no dot", "b.co.il"] };
  await put("/api/web-filter", web, { webFilter: cleanWebFilter(web) });
  await put("/api/web-filter", { blocked: "a.org, b.org\nc.org" }, { webFilter: cleanWebFilter({ blocked: "a.org, b.org\nc.org" }) });
  await put("/api/permissions/auto-review", { on: "yes" }, { autoReview: false });
  await put("/api/chat/effort", { on: true }, { effortCalibration: { on: true } });
  await put("/api/pins", { pins: ["#/images", "#/images", "#/a-b/c"] }, { pins: ["#/images", "#/a-b/c"] });
  // A plugin page's saved value: the file as the app wrote it, `null` for none, and another spelling is the app's.
  const storage = join(dir, "plugin-data", "my-plugin", "storage");
  await mkdir(storage, { recursive: true });
  const saved = { b: [1, -0.5, "שלום"], a: null };
  await writeFile(join(storage, "k.1.json"), JSON.stringify(saved));
  await writeFile(join(storage, "odd.json"), "1.50");
  assert.equal(await read("/api/plugins/my-plugin/storage/k.1"), JSON.stringify({ value: saved }));
  assert.equal(await read("/api/plugins/my-plugin/storage/none"), '{"value":null}');
  for (const path of ["/api/plugins/my-plugin/storage/odd", "/api/plugins/My/storage/k", "/api/plugins/my-plugin/storage/a%2Fb"]) assert.equal(await askKesherdRoute(path, dir, options), undefined, path);
  const body = { goal: false, "a/b-c": true, "not a key": true, x: "yes" };
  assert.equal(await read("/api/chat-bar", { method: "PUT", body }), JSON.stringify({ patch: { chatBar: cleanBar(body) } }));
});
