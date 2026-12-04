import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadManager } from "./downloader.js";

/** A server that starts answering and never finishes, so a download stays "downloading" until stopped. */
async function stalled() {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-length": 1_000_000 });
    res.write(Buffer.alloc(10));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/x.bin` };
}

test("downloads survive closing the app: running and queued come back and start, paused ones come back paused, headers are not written", async () => {
  const { server, url } = await stalled();
  const dir = await mkdtemp(join(tmpdir(), "kesher-persist-"));
  const file = join(dir, "downloads.json");
  const first = new DownloadManager(1);
  try {
    await first.restore(file);
    const a = first.enqueue({ url, dest: join(dir, "a.bin"), label: "a", headers: { authorization: "Bearer SECRET" } });
    first.enqueue({ url, dest: join(dir, "b.bin"), label: "b" });
    const c = first.enqueue({ url, dest: join(dir, "c.bin"), label: "c" });
    first.pause(c.id);
    await first.flush();
    const text = await readFile(file, "utf8");
    assert.ok(!text.includes("SECRET"), "a token never reaches the file");
    assert.equal(JSON.parse(text).jobs.length, 3);
    first.cancel(a.id);

    // The app is opened again: a new manager reads the file.
    const second = new DownloadManager(1);
    second.headersFor = (req) => (req.dest.endsWith("a.bin") ? { authorization: "Bearer FRESH" } : undefined);
    assert.equal(await second.restore(file), 3);
    const by = (l: string) => second.list().find((j) => j.label === l)!;
    assert.equal(by("a").status, "downloading", "the first one starts again by itself");
    assert.equal(by("b").status, "queued");
    assert.equal(by("c").status, "paused", "a paused one waits for the user");
    // Resuming the paused one works as always.
    second.retry(by("c").id);
    assert.ok(["queued", "downloading"].includes(by("c").status));
    // A finished or dismissed one is not remembered.
    second.cancel(by("a").id);
    second.cancel(by("b").id);
    second.cancel(by("c").id);
    for (const j of second.list()) second.dismiss(j.id);
    await second.flush();
    assert.equal(JSON.parse(await readFile(file, "utf8")).jobs.length, 0);
    for (const j of first.list()) first.cancel(j.id);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("restore: no file or a broken one brings back nothing and never throws", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-persist-"));
  assert.equal(await new DownloadManager(1).restore(join(dir, "none.json")), 0);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(dir, "bad.json"), "{not json");
  assert.equal(await new DownloadManager(1).restore(join(dir, "bad.json")), 0);
  await writeFile(join(dir, "odd.json"), JSON.stringify({ jobs: [{ req: { url: 5 } }, null, "x"] }));
  assert.equal(await new DownloadManager(1).restore(join(dir, "odd.json")), 0);
});

test("restore: a changed file cannot bring back a non-https address, a relative or .. path, or headers", async () => {
  const { cleanRestoredRequest } = await import("./downloader.js");
  const ok = { url: "https://huggingface.co/a/b.gguf", dest: join(tmpdir(), "m", "b.gguf"), sha256: "a".repeat(64), headers: { authorization: "Bearer X" }, extra: 1 };
  const clean = cleanRestoredRequest(ok);
  assert.ok(clean);
  assert.equal("headers" in clean, false);
  assert.equal("extra" in clean, false);
  assert.equal(cleanRestoredRequest({ ...ok, url: "file:///etc/passwd" }), undefined);
  assert.equal(cleanRestoredRequest({ ...ok, url: "http://example.com/x" }), undefined);
  assert.equal(cleanRestoredRequest({ ...ok, dest: "models/b.gguf" }), undefined);
  assert.equal(cleanRestoredRequest({ ...ok, dest: "/tmp/../etc/x" }), undefined);
  assert.equal(cleanRestoredRequest({ ...ok, dest: "C:\\Users\\x\\..\\Startup\\a.exe" }), undefined);
  assert.equal(cleanRestoredRequest({ ...ok, sha256: "zz" })?.sha256, undefined);
});
