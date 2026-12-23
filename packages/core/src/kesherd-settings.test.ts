import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { askKesherdPatch } from "./kesherd-settings.js";
import { cleanBar } from "./routes/library.js";
import type { KesherServices } from "./services.js";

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
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
  t.after(async () => {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const config = KesherConfigSchema.parse({ browserKey: "planted-secret", chatBar: { goal: false }, keyboardShortcuts: { send: null }, webFilter: { safeSearch: "strict", blocked: ["a.example"] } });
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
  const body = { goal: false, "a/b-c": true, "not a key": true, x: "yes" };
  assert.equal(await read("/api/chat-bar", { method: "PUT", body }), JSON.stringify({ patch: { chatBar: cleanBar(body) } }));
});
