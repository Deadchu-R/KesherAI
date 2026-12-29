/** The identity check of the disk growth comparison in kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fastestGrowing, openSnapshots, type SnapRow } from "./disk-snapshots.js";
import { growthFromKesherd } from "./kesherd-disk-growth.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;
const GB = 1024 ** 3;

test("the fastest growing folders: kesherd's comparison equals the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-growth "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const stores = [await openSnapshots(dir), await openSnapshots(dir, { forceJson: true })];
  t.after(async () => {
    await stopChild(child);
    for (const store of stores) store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;

  const row = (path: string, depth: number, bytes: number): SnapRow => ({ path, depth, bytes, files: 1 });
  const day = 86_400_000;
  const rows = (n: number) => [
    row("C:\\", 0, 100 * GB),
    row("C:\\Users", 1, (10 + n) * GB),
    row("C:\\Users\\רועי", 2, (8 + n) * GB),
    row("C:\\tie-b", 1, n * GB),
    row("C:\\tie-a", 1, n * GB),
    ...(n > 3 ? [row("C:\\New", 1, 2 * GB)] : []),
    ...Array.from({ length: 12 }, (_, i) => row(`C:\\many\\${i}`, 2, n * (i + 1) * GB)),
  ];
  for (const store of stores) {
    const ask = { root: "C:\\", days: 7, store: store.kind, caseless: true };
    // Fewer than two scans: nothing to compare.
    await store.add({ at: day, root: "C:\\", bytes: GB }, rows(1));
    assert.deepEqual(await growthFromKesherd(ask, s), { growth: null }, store.kind);
    for (const [n, at] of [[2, 4], [4, 9], [7, 12]] as const) await store.add({ at: at * day, root: "C:\\", bytes: n * GB }, rows(n));
    for (const days of [1, 7, 7.5, 90]) {
      const here = await fastestGrowing(store, "C:\\", days, { caseless: true });
      assert.equal(JSON.stringify((await growthFromKesherd({ ...ask, days }, s))?.growth), JSON.stringify(here), `${store.kind} ${days}`);
    }
  }
});
