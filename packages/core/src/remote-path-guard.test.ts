import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { registerRemotePathGuard } from "./remote-path-guard.js";
import { ideRoutes } from "./routes/ide.js";

const PHONE = "192.168.1.50";

test("another device cannot name a path on another computer; this computer can; ordinary paths still work", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-remote-path-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "a.ts");
  await writeFile(file, "x");
  // A network-looking spelling that reaches the same local file, so an accepted path shows up as an opened one:
  // a doubled slash on Linux, the `\\?\` device form on Windows.
  const win = process.platform === "win32";
  const doubled = win ? `\\\\?\\${file}` : `/${file}`;
  const link = join(dir, "link.ts");
  // A link to the long local form is allowed on Windows, so there the link's target is a real network path.
  await symlink(win ? "\\\\host.invalid\\share\\a.ts" : doubled, link, "file");
  const chain = join(dir, "chain.ts");
  await symlink(link, chain, "file");
  const inner = join(dir, "inner.ts");
  await symlink("a.ts", inner);

  const opened: string[] = [];
  const app = Fastify();
  registerRemotePathGuard(app);
  await ideRoutes(app, { find: async () => [{ id: "ed", name: "Ed" }] as never, open: (_ide, f) => void opened.push(f) });
  app.post("/echo", async () => ({ ok: true }));
  app.get("/echo", async () => ({ ok: true }));
  t.after(() => app.close());
  const open = (path: string, from = PHONE) => app.inject({ method: "POST", url: "/api/ides/open", payload: { id: "ed", file: path }, remoteAddress: from });

  for (const path of [doubled, "\\\\host.invalid\\share\\a.ts", "//host.invalid/share/a.ts", "\\/host.invalid/share/a.ts", "\\\\?\\UNC\\host.invalid\\share", "//./pipe/x", "\\??\\UNC\\host.invalid\\s", "  //host.invalid/share", link, chain]) {
    const r = await open(path);
    assert.equal(r.statusCode, 400, path);
    assert.match(r.json().error, /another computer/, path);
  }
  assert.deepEqual(opened, []);

  // Every route, wherever the path sits in the request.
  const post = (payload: object) => app.inject({ method: "POST", url: "/echo", payload, remoteAddress: PHONE });
  for (const payload of [{ folder: "//host.invalid/s" }, { folders: ["ok", "\\\\host.invalid\\s"] }, { params: { arguments: { path: "//host.invalid/s" } } }, { codeFolder: "//host.invalid/s" }]) assert.equal((await post(payload)).statusCode, 400, JSON.stringify(payload));
  assert.equal((await app.inject({ url: "/echo?path=%5C%5Chost.invalid%5Cs", remoteAddress: PHONE })).statusCode, 400);
  // Through a tunnel the address is this computer's, but the request is not.
  assert.equal((await app.inject({ method: "POST", url: "/echo", payload: { path: "//host.invalid/s" }, remoteAddress: "127.0.0.1", headers: { "cf-connecting-ip": "203.0.113.9" } })).statusCode, 400);

  // Legitimate: a local file and a local link from the phone, text that only looks like a comment, and anything from this computer.
  assert.equal((await open(file)).statusCode, 200);
  assert.equal((await open(inner)).statusCode, 200);
  assert.equal((await post({ path: "src/a.ts", text: "//host.invalid/s", source: "// a comment" })).statusCode, 200);
  assert.equal((await open(doubled, "127.0.0.1")).statusCode, 200);
});
