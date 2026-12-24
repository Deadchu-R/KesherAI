import assert from "node:assert/strict";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";
import { kesherdDownloader, kesherdPlace } from "./kesherd-download.js";
import type { KesherServices } from "./services.js";

const TOKEN = "test-token-0123456789";
const root = join(tmpdir(), "kesher-app");

/** Just the services the fetcher needs. */
function services(kesherd: Record<string, unknown>, more: Record<string, unknown> = {}): Pick<KesherServices, "config" | "paths" | "kesherd"> {
  return { config: KesherConfigSchema.parse({ kesherd, ...more }), paths: { root } } as unknown as Pick<KesherServices, "config" | "paths" | "kesherd">;
}

test("only a file in the app's own folders has a place for kesherd", () => {
  const s = services({}, { heavyDir: join(tmpdir(), "heavy") });
  assert.deepEqual(kesherdPlace(s, join(root, "engines", "llama.cpp", "a.zip")), { root: "engines", path: "llama.cpp/a.zip" });
  assert.deepEqual(kesherdPlace(s, join(root, "models", "chat", "m.gguf")), { root: "models", path: "chat/m.gguf" });
  assert.deepEqual(kesherdPlace(s, join(tmpdir(), "heavy", "models", "m.gguf")), { root: "heavy-models", path: "m.gguf" });
  for (const dest of [join(root, "config.json"), join(root, "engines"), join(tmpdir(), "x.bin"), join(root, "models", "..", "x")]) assert.equal(kesherdPlace(s, dest), undefined, dest);
});

test("the fetcher follows a run, and stops it when told", async (t) => {
  let states = ["running", "done"];
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      asked.push(`${req.method} ${req.url?.split("?")[0]} ${body}`);
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") return res.end(JSON.stringify({ run: 3 }));
      res.end(JSON.stringify({ state: states.shift() ?? "cancelled", bytes: 4, folders: 9 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const before = { url: process.env.KESHERD_URL, token: process.env.KESHERD_TOKEN };
  process.env.KESHERD_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    for (const [name, value] of [["KESHERD_URL", before.url], ["KESHERD_TOKEN", before.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const req = { url: "https://huggingface.co/a/b/resolve/main/m.gguf", dest: join(root, "models", "m.gguf") };
  const seen: Array<[number, number | undefined]> = [];
  const context = { signal: new AbortController().signal, sha256: "A".repeat(64), size: 9, limited: () => false, progress: (n: number, total?: number) => void seen.push([n, total]) };

  assert.equal(await kesherdDownloader(() => services({ enabled: false }))(req, context), false);
  assert.equal(asked.length, 0, "off: not asked");

  const fetcher = kesherdDownloader(() => services({ enabled: true }));
  assert.equal(await fetcher(req, context), true);
  assert.equal(asked[0], `POST /v1/runs ${JSON.stringify({ kind: "download", url: req.url, root: "models", path: "m.gguf", sha256: "a".repeat(64), size: 9 })}`);
  assert.deepEqual(seen, [[4, 9]]);

  states = ["cancelled"];
  asked.length = 0;
  assert.equal(await fetcher(req, { ...context, limited: () => true }), false);
  assert.ok(asked.some((a) => a.startsWith('POST /v1/runs/cancel {"run":3}')));
});
