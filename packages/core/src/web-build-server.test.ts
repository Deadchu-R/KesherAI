import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { GAME_TAILSCALE_PORT, WebBuildServer, gameRoute } from "./web-build-server.js";

async function setup() {
  const proj = await mkdtemp(join(tmpdir(), "kesher-wbs-"));
  const out = join(proj, "Builds", "Web");
  await mkdir(join(out, "Build"), { recursive: true });
  await writeFile(join(out, "index.html"), "<html>game</html>");
  await writeFile(join(out, "Build", "g.wasm.br"), "BR");
  await writeFile(join(out, "Build", "g.data.gz"), "GZ");
  await writeFile(join(out, "g.pck"), "0123456789");
  await writeFile(join(proj, "secret.txt"), "outside");
  const tailscale: number[] = [];
  const games = new WebBuildServer(undefined, { tailscale: async (p) => void tailscale.push(p), tunnel: async () => "https://g-h.trycloudflare.com/" });
  const port = await games.listen("127.0.0.1", 0);
  const plain = await games.builds.register(proj, "Builds/Web", false);
  const base = `http://127.0.0.1:${port}`;
  return { proj, games, port, base, plain, tailscale, done: async () => (await games.close(), await rm(proj, { recursive: true, force: true })) };
}

/** A raw request (fetch normalises `..` away; this sends the path as written). */
function raw(port: number, path: string, method = "GET"): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((ok, fail) => {
    const r = request({ host: "127.0.0.1", port, path, method }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    r.on("error", fail);
    r.end();
  });
}

test("game server: files with the right types and encodings, Range on plain files, no cookies, nosniff", async () => {
  const s = await setup();
  try {
    const id = s.plain.id;
    const wasm = await fetch(`${s.base}/${id}/Build/g.wasm.br`);
    assert.equal(wasm.headers.get("content-type"), "application/wasm");
    assert.equal(wasm.headers.get("content-encoding"), "br");
    assert.equal(wasm.headers.get("x-content-type-options"), "nosniff");
    assert.equal(wasm.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(wasm.headers.get("cross-origin-embedder-policy"), null, "no COEP for a build without threads");
    assert.equal(wasm.headers.get("set-cookie"), null);
    const data = await raw(s.port, `/${id}/Build/g.data.gz`);
    assert.equal(data.headers["content-encoding"], "gzip");
    assert.equal(await (await fetch(`${s.base}/${id}/`)).text(), "<html>game</html>");
    const part = await fetch(`${s.base}/${id}/g.pck`, { headers: { range: "bytes=2-4" } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), "234");
    assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
    assert.equal((await fetch(`${s.base}/${id}/g.pck`, { headers: { range: "bytes=50-" } })).status, 416);
    assert.equal((await raw(s.port, `/${id}/Build/g.wasm.br`)).headers["accept-ranges"], undefined, "a pre-compressed file is always whole");
    const head = await raw(s.port, `/${id}/g.pck`, "HEAD");
    assert.deepEqual([head.status, head.body, head.headers["content-length"]], [200, "", "10"]);
  } finally {
    await s.done();
  }
});

test("game server: a threaded build gets COOP/COEP on its files and the player page", async () => {
  const s = await setup();
  try {
    // Register the same folder again with threads forced.
    const b = await s.games.builds.register(s.proj, "Builds/Web", true);
    const page = await fetch(`${s.base}/${b.id}/__player?lang=en`);
    assert.equal(page.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(page.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.match(await page.text(), /Back/);
    const f = await fetch(`${s.base}/${b.id}/g.pck`);
    assert.equal(f.headers.get("cross-origin-embedder-policy"), "require-corp");
  } finally {
    await s.done();
  }
});

test("game server: only build files — no /api, no listing, no traversal, no other methods", async () => {
  const s = await setup();
  try {
    const id = s.plain.id;
    for (const path of ["/", "/api/chat", "/api/settings", "/v1/models", `/${"0".repeat(32)}/`, "/guess/", `/${id}/../../secret.txt`, `/${id}/..%2f..%2fsecret.txt`, `/${id}/%2e%2e/%2e%2e/secret.txt`, `/${id}/Build`, `/${id}/%E0%A4%A`]) {
      const r = await raw(s.port, path);
      assert.equal(r.status, 404, path);
      assert.equal(r.body.includes("outside"), false, path);
    }
    assert.equal((await raw(s.port, `/${id}/`, "POST")).status, 405);
    assert.equal((await raw(s.port, `/${id}/`, "OPTIONS")).status, 405);
    const redirect = await raw(s.port, `/${id}`);
    assert.deepEqual([redirect.status, redirect.headers.location], [302, `/${id}/`]);
  } finally {
    await s.done();
  }
});

test("gameRoute: direct for addresses and explicit ports, Tailscale for *.ts.net, its own tunnel for other names", () => {
  assert.deepEqual(gameRoute("127.0.0.1:8080"), { kind: "direct", hostname: "127.0.0.1" });
  assert.deepEqual(gameRoute("localhost"), { kind: "direct", hostname: "localhost" });
  assert.deepEqual(gameRoute("192.168.1.5:8080"), { kind: "direct", hostname: "192.168.1.5" });
  assert.deepEqual(gameRoute("[::1]:8080"), { kind: "direct", hostname: "[::1]" });
  assert.deepEqual(gameRoute("pc.local:8080"), { kind: "direct", hostname: "pc.local" });
  assert.deepEqual(gameRoute("PC.tail1234.ts.net"), { kind: "tailscale", hostname: "pc.tail1234.ts.net" });
  assert.deepEqual(gameRoute("abc-def.trycloudflare.com"), { kind: "tunnel" });
  assert.deepEqual(gameRoute("kesher.example.com"), { kind: "tunnel" });
  assert.equal(gameRoute("evil host"), undefined);
  assert.equal(gameRoute(undefined), undefined);
});

test("origin: the same host with the game port, Tailscale's 8443, or the game's own tunnel", async () => {
  const s = await setup();
  try {
    assert.equal(await s.games.origin("192.168.1.5:8080"), `http://192.168.1.5:${s.port}`);
    assert.equal(await s.games.origin("pc.tail1.ts.net"), `https://pc.tail1.ts.net:${GAME_TAILSCALE_PORT}`);
    assert.deepEqual(s.tailscale, [s.port], "Tailscale passes 8443 to the game port only");
    assert.equal(await s.games.origin("abc-def.trycloudflare.com"), "https://g-h.trycloudflare.com");
    await assert.rejects(s.games.origin("bad host"), /cannot open games/);
    await s.games.close();
    await assert.rejects(s.games.origin("127.0.0.1:8080"), (e: Error & { code?: number }) => e.code === 503);
  } finally {
    await s.done();
  }
});

test("listen: a busy preferred port moves to the next free one", async () => {
  const blocker = createServer();
  const busy = await new Promise<number>((ok) => blocker.listen(0, "127.0.0.1", () => ok((blocker.address() as { port: number }).port)));
  const games = new WebBuildServer();
  try {
    const got = await games.listen("127.0.0.1", busy);
    assert.notEqual(got, busy);
    assert.equal(games.port, got);
    assert.equal(await games.listen("127.0.0.1", busy), got, "a second listen keeps the port");
  } finally {
    await games.close();
    blocker.close();
  }
});
