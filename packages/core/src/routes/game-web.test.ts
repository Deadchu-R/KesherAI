import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedOrigin, registerRemoteAuth } from "../auth.js";
import { gameWebRoutes, type WebPlayDeps } from "./game-web.js";
import { WebBuildServer } from "../web-build-server.js";
import type { GameProject } from "../game-projects.js";
import { waitFor } from "../test-util.js";

async function setup(kind: GameProject["kind"] = "unity", extra: Record<string, string> = {}) {
  const proj = await mkdtemp(join(tmpdir(), "kesher-webr-"));
  const out = join(proj, "Builds", "Web");
  await mkdir(join(out, "Build"), { recursive: true });
  await writeFile(join(out, "index.html"), "<html>game</html>");
  await writeFile(join(out, "Build", "g.wasm.br"), "BR");
  await writeFile(join(out, "g.pck"), "0123456789");
  for (const [n, t] of Object.entries(extra)) await writeFile(join(proj, n), t);
  const calls: string[][] = [];
  const deps: WebPlayDeps = {
    cliRaw: async (a) => { calls.push(a); await writeFile(join(out, "index.html"), "built"); return { code: 0, stdout: "ok", stderr: "" }; },
    godotExe: async () => "/g/godot",
    run: async (exe, a) => { calls.push([exe, ...a]); return { code: 0, stdout: "", stderr: "" }; },
  };
  const project: GameProject = { kind, name: "G", path: proj };
  const app = Fastify();
  registerRemoteAuth(app, () => "secret-token-123");
  const games = new WebBuildServer(undefined, { tunnel: async () => "https://game-x.trycloudflare.com" });
  const port = await games.listen("127.0.0.1", 47_000 + Math.floor(Math.random() * 2000));
  gameWebRoutes(app, deps, async (p) => (p === proj ? project : undefined), games);
  await app.ready();
  app.addHook("onClose", () => games.close());
  return { app, proj, calls, games, port };
}

const REMOTE = { remoteAddress: "10.0.0.7" };
const key = { authorization: "Bearer secret-token-123" };

test("register: the player's address is on the game origin (its own port), never KesherAI's", async () => {
  const { app, proj, port } = await setup();
  try {
    const r = (await app.inject({ method: "POST", url: "/api/games/web-builds", headers: { host: "127.0.0.1:8080" }, payload: { projectId: proj, lang: "en" } })).json() as { id: string; url: string };
    assert.equal(r.url, `http://127.0.0.1:${port}/${r.id}/__player?lang=en`);
    const page = await fetch(r.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(`src="/${r.id}/"`));
    assert.equal((await fetch(`http://127.0.0.1:${port}/${r.id}/`)).status, 200);
    // Through a Cloudflare address: the game's own tunnel, not the app's.
    const t = (await app.inject({ method: "POST", url: "/api/games/web-builds", headers: { host: "abc-def.trycloudflare.com", ...key }, payload: { projectId: proj }, ...REMOTE })).json() as { url: string };
    assert.match(t.url, /^https:\/\/game-x\.trycloudflare\.com\/[0-9a-f]{32}\/__player\?lang=he$/);
  } finally {
    await app.close();
  }
});

test("the old same-origin addresses serve nothing: a known id is sent to the game origin, an unknown one is a 404", async () => {
  const { app, proj, port } = await setup();
  try {
    const r = (await app.inject({ method: "POST", url: "/api/games/web-builds", headers: { host: "127.0.0.1:8080" }, payload: { projectId: proj } })).json() as { id: string };
    const old = await app.inject({ url: `/games-web/${r.id}/Build/g.wasm.br`, headers: { host: "127.0.0.1:8080" } });
    assert.equal(old.statusCode, 302);
    assert.equal(old.headers.location, `http://127.0.0.1:${port}/${r.id}/Build/g.wasm.br`);
    assert.equal(old.body.includes("BR"), false);
    assert.equal((await app.inject({ url: `/games-web/${"0".repeat(32)}/` })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test("other devices: the API needs the key", async () => {
  const { app, proj } = await setup();
  try {
    const body = { projectId: proj };
    assert.equal((await app.inject({ method: "POST", url: "/api/games/web-builds", payload: body, ...REMOTE })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/api/games/web-builds", payload: body, headers: { authorization: "Bearer wrong" }, ...REMOTE })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/api/games/web-origin/firewall", ...REMOTE, headers: key })).statusCode, 403, "a phone cannot change the firewall");
  } finally {
    await app.close();
  }
});

test("KesherAI's API refuses a page from the game origin (another port is another origin)", () => {
  assert.equal(allowedOrigin("http://127.0.0.1:8081", "127.0.0.1:8080", "/api/chat"), false);
  assert.equal(allowedOrigin("http://localhost:8081", "localhost:8080", "/api/chat"), false);
  assert.equal(allowedOrigin("http://192.168.1.5:8081", "192.168.1.5:8080", "/api/chat"), false);
  assert.equal(allowedOrigin("http://127.0.0.1:8080", "127.0.0.1:8080", "/api/chat"), true);
});

test("only a project found on this computer, and only a folder inside it", async () => {
  const { app, proj } = await setup();
  const post = (payload: object) => app.inject({ method: "POST", url: "/api/games/web-builds", payload });
  assert.equal((await post({ projectId: "/etc" })).statusCode, 400);
  assert.equal((await post({ projectId: proj, folder: ".." })).statusCode, 400);
  assert.equal((await post({ projectId: proj, folder: "/tmp" })).statusCode, 400);
});

test("build for web: Unity runs the WebGL build with GE-21 preset, Godot needs a Web preset, Unreal says why not", async () => {
  const u = await setup("unity");
  assert.equal((await u.app.inject({ method: "POST", url: "/api/games/web-builds/build", payload: { projectId: u.proj } })).statusCode, 202);
  await waitFor(() => u.calls.length > 0);
  assert.deepEqual(u.calls[0]?.slice(2, 4), ["--target", "WebGL"]);
  // GE-21 preset: WASM32, 256 MB heap, Brotli compression (applied by default).
  const args = u.calls[0] ?? [];
  assert.ok(args.includes("--web-preset"), "GE-21 preset flag missing");
  assert.ok(args.includes("wasm32"), "WASM32 target missing from preset");
  assert.ok(args.includes("--web-initial-memory"), "initial memory flag missing");
  assert.ok(args.includes("268435456"), "256 MB heap value missing");
  assert.ok(args.includes("--web-compression"), "compression flag missing");
  assert.ok(args.includes("brotli"), "Brotli compression missing");
  const stNow = async () => (await u.app.inject({ url: `/api/games/web-builds?projectId=${encodeURIComponent(u.proj)}` })).json() as { canBuild: boolean; job: { state: string } };
  await waitFor(async () => (await stNow()).job?.state !== "running");
  const st = await stNow();
  assert.equal(st.canBuild, true);
  assert.equal(st.job.state, "done");

  const g = await setup("godot", { "export_presets.cfg": '[preset.0]\nname="Web"\nplatform="Web"\n' });
  assert.equal((await g.app.inject({ method: "POST", url: "/api/games/web-builds/build", payload: { projectId: g.proj } })).statusCode, 202);
  await waitFor(() => g.calls.length > 0);
  assert.equal(g.calls[0]?.[0], "/g/godot");
  assert.ok(g.calls[0]?.includes("--export-release"));

  const none = await setup("godot");
  assert.equal((await none.app.inject({ method: "POST", url: "/api/games/web-builds/build", payload: { projectId: none.proj } })).statusCode, 400);
  assert.equal(((await none.app.inject({ url: `/api/games/web-builds?projectId=${encodeURIComponent(none.proj)}` })).json() as { canBuild: boolean }).canBuild, false);

  const ue = await setup("unreal");
  const res = await ue.app.inject({ method: "POST", url: "/api/games/web-builds/build", payload: { projectId: ue.proj } });
  assert.equal(res.statusCode, 400);
  assert.match((res.json() as { error: string }).error, /no official web export/);
  assert.equal(ue.calls.length, 0);
});
