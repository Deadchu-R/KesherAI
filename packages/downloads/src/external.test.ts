import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DownloadManager, ExternalUnsure, type DownloadJob, type ExternalFetch } from "./downloader.js";

const ended = (dm: DownloadManager) =>
  new Promise<DownloadJob>((resolve) => dm.on("update", (job) => (["done", "failed", "paused"].includes(job.status) ? resolve(job) : undefined)));

test("another fetcher takes a new download; what it cannot do is done here", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-external-"));
  const server = createServer((req, res) => res.end(req.headers.range ? "rest" : "whole"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/f`;
  const asked: string[] = [];
  const fetchWith = async (name: string, external: ExternalFetch, more: Partial<Parameters<DownloadManager["enqueue"]>[0]> = {}) => {
    const dm = new DownloadManager();
    dm.external = (req, o) => {
      asked.push(name);
      return external(req, o);
    };
    const end = ended(dm);
    dm.enqueue({ url, dest: join(dir, name), ...more });
    return end;
  };

  const done = await fetchWith("a", async (req) => (await writeFile(req.dest, "theirs"), true));
  assert.deepEqual([done.status, done.received, done.total], ["done", 6, 6]);
  assert.equal((await fetchWith("b", async () => false)).received, 5);
  assert.equal((await fetchWith("c", async () => Promise.reject(new Error("gone")))).status, "done");
  assert.deepEqual(asked, ["a", "b", "c"]);

  // A token, a speed limit and a begun file never go to the other fetcher.
  const never: ExternalFetch = async () => assert.fail("not to be asked");
  assert.equal((await fetchWith("d", never, { headers: { authorization: "Bearer x" } })).status, "done");
  await writeFile(join(dir, "e.part"), "be");
  assert.equal((await fetchWith("e", never)).status, "done");
  const slow = new DownloadManager();
  slow.limit = 1e9;
  slow.external = never;
  const end = ended(slow);
  slow.enqueue({ url, dest: join(dir, "f") });
  assert.equal((await end).status, "done");

  // A pause while the other fetcher has it: it is told, and nothing is fetched here.
  const dm = new DownloadManager();
  let stopped = false;
  dm.external = (_req, o) =>
    new Promise((resolve) => {
      o.signal.addEventListener("abort", () => ((stopped = true), resolve(false)));
      dm.pause(dm.list()[0]!.id);
    });
  const paused = ended(dm);
  dm.enqueue({ url, dest: join(dir, "g") });
  assert.equal((await paused).status, "paused");
  await new Promise((r) => setTimeout(r, 100)); // flake-scan-ok: absence (nothing is fetched here after the pause)
  assert.equal(stopped, true);
  assert.equal(dm.list()[0]!.received, 0);
});

test("a fetcher that may still be writing the file: the download fails, and nothing is fetched here", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-external-"));
  let fetched = 0;
  const server = createServer((_req, res) => (fetched++, res.end("whole")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const dm = new DownloadManager();
  dm.external = async () => Promise.reject(new ExternalUnsure("not known"));
  const end = ended(dm);
  dm.enqueue({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}/f`, dest: join(dir, "a") });
  const job = await end;
  assert.deepEqual([job.status, job.error], ["failed", "not known"]);
  assert.equal(fetched, 0);
});
