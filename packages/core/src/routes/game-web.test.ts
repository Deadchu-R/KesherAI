import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerRemoteAuth } from "../auth.js";
import { gameWebRoutes, type WebPlayDeps } from "./game-web.js";
import type { GameProject } from "../game-projects.js";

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
  gameWebRoutes(app, deps, async (p) => (p === proj ? project : undefined));
  await app.ready();
  return { app, proj, calls };
}

const REMOTE = { remoteAddress: "10.0.0.7" };
const key = { authorization: "Bearer secret-token-123" };

test("register, then serve with the right headers; Range works on a plain file", async () => {
  const { app, proj } = await setup();
  const r = (await app.inject({ method: "POST", url: "/api/games/web-builds", payload: { projectId: proj, lang: "en" } })).json() as { id: string; url: string; threads: boolean };
  assert.match(r.url, new RegExp(`^/games-web/${r.id}/__player\\?lang=en$`));
  const wasm = await app.inject({ url: `/games-web/${r.id}/Build/g.wasm.br` });
  assert.equal(wasm.headers["content-type"], "application/wasm");
  assert.equal(wasm.headers["content-encoding"], "br");
  assert.equal(wasm.headers["cross-origin-embedder-policy"], undefined);
  assert.equal((await app.inject({ url: `/games-web/${r.id}/` })).body, "<html>game</html>");
  const part = await app.inject({ url: `/games-web/${r.id}/g.pck`, headers: { range: "bytes=2-4" } });
  assert.equal(part.statusCode, 206);
  assert.equal(part.body, "234");
  assert.equal(part.headers["content-range"], "bytes 2-4/10");
  assert.equal((await app.inject({ url: `/games-web/${r.id}/g.pck`, headers: { range: "bytes=50-" } })).statusCode, 416);
  // A pre-compressed file is always whole.
  assert.equal((await app.inject({ url: `/games-web/${r.id}/Build/g.wasm.br`, headers: { range: "bytes=0-0" } })).statusCode, 200);
  assert.equal((await app.inject({ url: `/games-web/${r.id}/..%2f..%2fetc/passwd` })).statusCode, 404);
  assert.equal((await app.inject({ url: `/games-web/${r.id}/Build` })).statusCode, 404);
});

test("a threaded build gets COOP/COEP on the files and the player page", async () => {
  const { app, proj } = await setup();
  const r = (await app.inject({ method: "POST", url: "/api/games/web-builds", payload: { projectId: proj, threads: true } })).json() as { id: string; url: string };
  const f = await app.inject({ url: `/games-web/${r.id}/g.pck` });
  assert.equal(f.headers["cross-origin-opener-policy"], "same-origin");
  assert.equal(f.headers["cross-origin-embedder-policy"], "require-corp");
  const page = await app.inject({ url: r.url });
  assert.equal(page.headers["cross-origin-embedder-policy"], "require-corp");
  assert.match(page.body, /חזרה/);
});

test("other devices: the API needs the key; a build address needs its random id", async () => {
  const { app, proj } = await setup();
  const body = { projectId: proj };
  assert.equal((await app.inject({ method: "POST", url: "/api/games/web-builds", payload: body, ...REMOTE })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/games/web-builds", payload: body, headers: { authorization: "Bearer wrong" }, ...REMOTE })).statusCode, 401);
  const r = (await app.inject({ method: "POST", url: "/api/games/web-builds", payload: body, headers: key, ...REMOTE })).json() as { id: string };
  assert.equal((await app.inject({ url: `/games-web/${r.id}/`, ...REMOTE })).statusCode, 200);
  assert.equal((await app.inject({ url: `/games-web/${"0".repeat(32)}/`, ...REMOTE })).statusCode, 404);
  assert.equal((await app.inject({ url: "/games-web/guess/", ...REMOTE })).statusCode, 404);
});

test("only a project found on this computer, and only a folder inside it", async () => {
  const { app, proj } = await setup();
  const post = (payload: object) => app.inject({ method: "POST", url: "/api/games/web-builds", payload });
  assert.equal((await post({ projectId: "/etc" })).statusCode, 400);
  assert.equal((await post({ projectId: proj, folder: ".." })).statusCode, 400);
  assert.equal((await post({ projectId: proj, folder: "/tmp" })).statusCode, 400);
});

test("build for web: Unity runs the WebGL build, Godot needs a Web preset, Unreal says why not", async () => {
  const u = await setup("unity");
  assert.equal((await u.app.inject({ method: "POST", url: "/api/games/web-builds/build", payload: { projectId: u.proj } })).statusCode, 202);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(u.calls[0]?.slice(2, 4), ["--target", "WebGL"]);
  const st = (await u.app.inject({ url: `/api/games/web-builds?projectId=${encodeURIComponent(u.proj)}` })).json() as { canBuild: boolean; job: { state: string } };
  assert.equal(st.canBuild, true);
  assert.equal(st.job.state, "done");

  const g = await setup("godot", { "export_presets.cfg": '[preset.0]\nname="Web"\nplatform="Web"\n' });
  assert.equal((await g.app.inject({ method: "POST", url: "/api/games/web-builds/build", payload: { projectId: g.proj } })).statusCode, 202);
  await new Promise((r) => setTimeout(r, 50));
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
