import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { lspInKesherd } from "./kesherd-lsp.js";
import { LanguageServers } from "./lsp.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Just the services the link needs. */
function services(kesherd: Record<string, unknown>, root = tmpdir()): Pick<KesherServices, "config" | "paths" | "kesherd"> {
  return { config: KesherConfigSchema.parse({ kesherd }), paths: { root } } as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
}

test("the language server in kesherd: nothing while it is off or cannot start it", async (t) => {
  const real = globalThis.fetch;
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    globalThis.fetch = real;
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
  });
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    return new Response("{}", { status: 503 });
  }) as typeof fetch;
  const none = () => assert.fail("nothing to tell");
  assert.equal(await lspInKesherd(services({ enabled: false }))("p", none, none), undefined);
  assert.equal(asked, 0);
  assert.equal(await lspInKesherd(services({ enabled: true, url: "http://127.0.0.1:9" }))("p", none, none), undefined);
  assert.equal(asked, 1);
});

/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). The fake server is a shell script. */
test("the language server in kesherd: the editor talks to it", { skip: !process.env.KESHERD_BIN || process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-lsp "));
  const home = join(dir, "home");
  const project = join(dir, "p");
  await mkdir(join(home, ".dotnet", "tools"), { recursive: true });
  await mkdir(project);
  await writeFile(join(project, "Game.sln"), "");
  // Says its arguments, then echoes what it is sent.
  const script = `#!/bin/sh\nm="{\\"args\\":\\"$*\\"}"\nprintf 'Content-Length: %s\\r\\n\\r\\n%s' "\${#m}" "$m"\nexec cat\n`;
  await writeFile(join(home, ".dotnet", "tools", "csharp-ls"), script, { mode: 0o700 });
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, HOME: home, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [project])) }, stdio: "ignore" });
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(async () => {
    await stopChild(child);
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
    await rm(dir, { recursive: true, force: true });
  });
  const s = services({ enabled: true, url: `http://127.0.0.1:${port}` }, dir);
  for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/v1/health`).catch(() => undefined)); i++) await new Promise((r) => setTimeout(r, 50));
  let started = 0;
  const inKesherd = lspInKesherd(s);
  const servers = new LanguageServers(() => join(home, ".dotnet", "tools", "csharp-ls"), async (...args) => {
    const pipe = await inKesherd(...args);
    if (pipe) started++;
    return pipe;
  });
  t.after(() => servers.stopAll());
  const got: string[] = [];
  const has = async (n: number) => {
    for (let i = 0; i < 200 && got.length < n; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(got.length >= n, `${got.length} of ${n}`);
  };
  const link = await servers.connect(project, (json) => got.push(json));
  assert.equal(started, 1, "kesherd started it");
  await has(1);
  assert.deepEqual(JSON.parse(got[0]!), { args: `--solution ${join(project, "Game.sln")}` });
  for (let id = 1; id <= 20; id++) link.send(JSON.stringify({ jsonrpc: "2.0", id, method: "x", params: { text: "שלום" } }));
  await has(21);
  assert.deepEqual(got.slice(1).map((m) => (JSON.parse(m) as { id: number }).id), Array.from({ length: 20 }, (_, i) => i + 1));
  servers.stopAll();
  // A project kesherd may not read is left to the app.
  assert.equal(await inKesherd(home, () => undefined, () => undefined), undefined);
});
