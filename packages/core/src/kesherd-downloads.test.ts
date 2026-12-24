import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { KesherdDownloads } from "./kesherd-downloads.js";

const TOKEN = "test-token-0123456789";
const bin = process.env.KESHERD_BIN;

async function until(what: () => boolean, say: () => string): Promise<void> {
  const end = Date.now() + 20_000;
  while (!what()) {
    assert.ok(Date.now() < end, say());
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function listen(t: TestContext, server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("with no kesherd the list stays the app's own", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-dl-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dm = new KesherdDownloads(1);
  dm.useKesherd({ options: () => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN } }), dataDir: root, token: () => undefined });
  dm.timing = { giveUpMs: 100, takeEveryMs: 20, idleWait: 1, pauseMs: 20 };
  const restored = dm.restore(join(root, "downloads.json"));
  const early = dm.enqueue({ url: "http://127.0.0.1:1/x.bin", dest: join(root, "x.bin") }, true);
  await restored;
  assert.equal(dm.inKesherd, false);
  assert.deepEqual(dm.list().map((j) => [j.id, j.status]), [[early.id, "paused"]], "what was added meanwhile is kept");
  await dm.flush();
});

test("kesherd holds the list and the app fetches what it is given", { skip: !bin && "set KESHERD_BIN", timeout: 60_000 }, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kesher-dl-")));
  await mkdir(join(root, "kesherd"));
  let release: (() => void) | undefined;
  const files = await listen(t, createServer((req, res) => {
    // The probe for ranges (a big file comes in parts) is answered at once.
    if (req.url === "/slow.bin" && !req.headers.range) {
      res.writeHead(200, { "content-length": "4" });
      res.write("ab");
      release = () => res.end("cd");
      return;
    }
    res.end("weights");
  }));
  const port = await new Promise<number>((resolve) => {
    const probe = createTcp().listen(0, "127.0.0.1", () => {
      const at = (probe.address() as { port: number }).port;
      probe.close(() => resolve(at));
    });
  });
  const kesherd = spawn(bin!, ["--port", String(port), "--data-dir", join(root, "kesherd")], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
  t.after(async () => {
    kesherd.kill();
    await new Promise((r) => (kesherd.exitCode === null && kesherd.signalCode === null ? kesherd.once("exit", r) : r(undefined)));
    await rm(root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const list = join(root, "downloads.json");
  const client = () => {
    const dm = new KesherdDownloads(1);
    dm.useKesherd({ options: () => ({ enabled: true, target: { url, token: TOKEN } }), dataDir: root, token: () => undefined });
    dm.timing = { giveUpMs: 2000, takeEveryMs: 50, idleWait: 1, pauseMs: 20 };
    return dm;
  };
  const dm = client();
  await dm.restore(list);
  assert.equal(dm.inKesherd, true);
  const dest = join(root, "engines", "a.zip");
  const slow = dm.enqueue({ url: `${files}/slow.bin`, dest, label: "engine" });
  const next = dm.enqueue({ url: `${files}/b.zip`, dest: join(root, "engines", "b.zip") });
  const said = () => JSON.stringify(dm.list());
  await until(() => dm.get(slow.id)?.status === "downloading" && !!release, said);
  assert.equal(dm.get(next.id)?.status, "queued");
  assert.ok(dm.pause(next.id));
  release!();
  await until(() => dm.get(slow.id)?.status === "done", said);
  assert.equal(await readFile(dest, "utf8"), "abcd");
  await until(() => dm.get(next.id)?.status === "paused", said);
  // The app closes; the list is in the file for the next start, in kesherd or not.
  await dm.flush();
  assert.match(await readFile(list, "utf8"), new RegExp(`"id":"${next.id}".*"status":"paused"`));
  const again = client();
  await again.restore(list);
  assert.deepEqual(again.list().map((j) => [j.id, j.status]), [[next.id, "paused"]]);
  again.retry(next.id);
  await until(() => again.get(next.id)?.status === "done", () => JSON.stringify(again.list()));
  assert.equal((await stat(join(root, "engines", "b.zip"))).size, 7);
  assert.ok(await again.verify(next.id, async () => "0".repeat(64)));
  await until(() => again.get(next.id)?.integrity === "bad", () => JSON.stringify(again.list()));
  await again.flush();
});
