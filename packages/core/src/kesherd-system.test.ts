/**
 * The system settings routes and kesherd (K82, docs/KESHERD.md): kesherd answers the keyboard read and the two
 * internet-link setting patches; what controls the computer or opens remote access stays in the app.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify, { type InjectOptions } from "fastify";
import { KesherConfigSchema, type KesherConfig } from "./config.js";
import { systemRoutes } from "./routes/system.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Just the services these routes need; `url`: the kesherd to ask (none: kesherd off). */
function services(data: string, url: string | undefined, saved: string[], config: Record<string, unknown> = {}): KesherServices {
  return {
    config: { ...KesherConfigSchema.parse(config), kesherd: { enabled: !!url } },
    paths: { root: data },
    kesherd: { target: () => ({ url, token: TOKEN }) },
    saveConfig: async () => void saved.push("saved"),
    tunnel: { status: () => ({ running: false }) },
  } as unknown as KesherServices;
}

/** One request to a fresh app: the answer, the settings after it and how often they were saved. */
async function ask(s: KesherServices, saved: string[], request: InjectOptions) {
  const app = Fastify();
  await systemRoutes(app, s);
  saved.length = 0;
  const res = await app.inject(request);
  await app.close();
  const { kesherd: _on, ...config }: KesherConfig = s.config;
  return { status: res.statusCode, body: res.body, config: JSON.stringify(config), saved: saved.length };
}

test("a caller from another device is refused before kesherd is asked, and nothing changes", async (t) => {
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    return new Response('{"patch":{"remote":{"anywhereMode":"tailscale"}}}');
  }) as typeof fetch;
  const saved: string[] = [];
  const s = services(tmpdir(), "http://127.0.0.1:9", saved);
  const before = JSON.stringify(s.config);
  const local: Array<["GET" | "PUT" | "POST", string, object?]> = [
    ["GET", "/api/remote"],
    ["GET", "/api/logs/folder"],
    ["GET", "/api/remote/https"],
    ["POST", "/api/remote/https", { on: true }],
    ["PUT", "/api/remote/anywhere-mode", { mode: "tailscale" }],
    ["PUT", "/api/remote/allow-funnel", { on: true }],
    ["POST", "/api/remote/cloudflare/login"],
    ["POST", "/api/remote/cloudflare/setup", { hostname: "k.example" }],
    ["POST", "/api/remote/anywhere", { on: true }],
  ];
  // Another device on the network, and a request that came through a tunnel on this computer.
  const callers: InjectOptions[] = [
    { remoteAddress: "192.168.1.20", headers: { host: "192.168.1.5:7420" } },
    { remoteAddress: "127.0.0.1", headers: { host: "localhost:7420", "cf-connecting-ip": "203.0.113.7" } },
  ];
  for (const caller of callers) {
    for (const [method, url, payload] of local) {
      const answer = await ask(s, saved, { ...caller, method, url, ...(payload ? { payload } : {}) });
      assert.equal(answer.status, 403, `${method} ${url}`);
      assert.equal(answer.saved, 0, `${method} ${url}`);
    }
  }
  assert.equal(asked, 0);
  assert.equal(JSON.stringify(s.config), before);
  // This computer's own request does reach kesherd, so the count above means something.
  assert.equal((await ask(s, saved, { method: "PUT", url: "/api/remote/anywhere-mode", payload: { mode: "tailscale" } })).status, 200);
  assert.equal(asked, 1);
});

test("kesherd serves none of the routes that control the computer, answer approvals or open remote access", async () => {
  // The rules: a file per group, and guard.rs beside them.
  const src = new URL("../../../apps/kesherd/crates/kesher-core/src/", import.meta.url);
  const files = ["guard.rs", ...(await readdir(new URL("guard_rules/", src))).map((name) => `guard_rules/${name}`)];
  const guard = (await Promise.all(files.map((name) => readFile(new URL(name, src), "utf8")))).join("\n");
  const rules = new Set([...guard.matchAll(/\("(GET|PUT|POST|DELETE)", "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`));
  // The rules are read: the moved routes are there.
  for (const moved of ["GET /api/settings/keyboard", "PUT /api/remote/anywhere-mode", "PUT /api/remote/allow-funnel"]) assert.ok(rules.has(moved), moved);
  const stays = [...rules].filter((r) => /\/api\/(system\/|remote(\/links|\/https|\/cloudflare|\/anywhere)?$|remote\/cloudflare\/|quick-|logs\/|tools\/)/.test(r));
  assert.deepEqual(stays, []);
});

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the keyboard read and the internet link's settings: the same with kesherd as without it", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-system "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const real = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = real;
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = await real(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false);
    if (!up) await new Promise((done) => setTimeout(done, 50));
  }
  assert.ok(up, "kesherd did not start");
  let answered = 0;
  globalThis.fetch = (async (input, init) => {
    const response = await real(input, init);
    if (response.status === 200) answered++;
    return response;
  }) as typeof fetch;

  const saved: string[] = [];
  const same = async (request: InjectOptions, fromKesherd: boolean, config: Record<string, unknown> = {}) => {
    const without = await ask(services(dir, undefined, saved, config), saved, request);
    answered = 0;
    const withIt = await ask(services(dir, url, saved, config), saved, request);
    const what = `${request.method} ${String(request.url)} ${JSON.stringify(request.payload)}`;
    assert.deepEqual(withIt, without, what);
    assert.equal(answered, fromKesherd ? 1 : 0, what);
  };

  const keyboard: InjectOptions = { method: "GET", url: "/api/settings/keyboard" };
  // No settings file yet: kesherd declines and the app answers.
  await same(keyboard, false);
  const config = { keyboardShortcuts: { send: "Ctrl+Enter", search: null }, keyboardOff: true };
  await writeFile(join(dir, "config.json"), `${JSON.stringify(KesherConfigSchema.parse(config), null, 2)}\n`);
  await same(keyboard, true, config);

  const put = (path: string, payload: object): InjectOptions => ({ method: "PUT", url: path, payload });
  for (const mode of ["quick", "cloudflare", "tailscale"]) await same(put("/api/remote/anywhere-mode", { mode }), true);
  for (const bad of [{ mode: "open" }, { mode: 1 }, {}]) await same(put("/api/remote/anywhere-mode", bad), false);
  // Off while it is already off, so no Tailscale program is started.
  for (const on of [true, false]) await same(put("/api/remote/allow-funnel", { on }), true);
  for (const bad of [{ on: "yes" }, { on: 1 }, {}]) await same(put("/api/remote/allow-funnel", bad), false);
});
