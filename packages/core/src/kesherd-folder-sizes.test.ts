/** The identity check of PC Health's folder walks in kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { treeBytes } from "./data-drive.js";
import { folderSizesFromKesherd, gameSizes, treeSizes } from "./kesherd-folder-sizes.js";
import { measureSpots, type CleanSpot } from "./pc-clean.js";
import { folderBytes } from "./pc-games.js";
import { folderSize } from "./pc-health.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A folder with a tree in it, a running kesherd, and the settings of an app that asks it. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-sizes "));
  const app = await mkdtemp(join(tmpdir(), "kesherd-sizes-app "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, [dir])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    for (const d of [dir, app]) await rm(d, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await mkdir(join(dir, "tree", "תיקייה", "deeper"), { recursive: true });
  await mkdir(join(dir, "outside"));
  await writeFile(join(dir, "outside", "big"), "x".repeat(5000));
  await writeFile(join(dir, "tree", "a.txt"), "x".repeat(10));
  await writeFile(join(dir, "tree", "תיקייה", "b"), "x".repeat(200));
  await writeFile(join(dir, "tree", "תיקייה", "deeper", "c"), "x".repeat(3000));
  // A junction needs no rights on Windows.
  await symlink(join(dir, "outside"), join(dir, "tree", "link"), "junction");
  const s = { config: { kesherd: { enabled: true } }, paths: { root: app }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  return { dir, s };
}

test("PC Health's folder sizes: kesherd counts as the app does", { skip }, async (t) => {
  const { dir, s } = await setup(t);
  const paths = [join(dir, "tree"), join(dir, "outside"), join(dir, "missing")];
  const sizes = await folderSizesFromKesherd("/api/pc-health/sizes", paths.map((path) => ({ path, maxEntries: 60_000, maxMs: 4000 })), s, 6000);
  assert.deepEqual(sizes, await Promise.all(paths.map(async (p) => (await folderSize("x", p)).bytes)));
  // A walk that meets its limit is left to the app.
  assert.deepEqual(await folderSizesFromKesherd("/api/pc-health/sizes", [{ path: paths[0], maxEntries: 1, maxMs: 4000 }], s, 6000), [null]);
});

test("the cleaner's sizes: kesherd's count equals the app's", { skip }, async (t) => {
  const { dir, s } = await setup(t);
  const old = new Date(Date.now() - 48 * 3_600_000);
  await utimes(join(dir, "tree", "תיקייה", "b"), old, old);
  const spot = (id: string, dirs: string[], olderThanHours?: number): CleanSpot => ({ id, he: "א", en: "a", noteHe: "ב", noteEn: "b", dirs, ...(olderThanHours ? { olderThanHours } : {}) });
  const spots = [spot("all", [join(dir, "tree"), join(dir, "outside")]), spot("old", [join(dir, "tree"), join(dir, "missing")], 24)];
  let asked: Array<number | null> | undefined;
  const there = await measureSpots(spots, async (dirs) => (asked = await folderSizesFromKesherd("/api/storage/clean/sizes", dirs, s, 10_000)));
  assert.deepEqual(asked, [3210, 5000, 200, 0]);
  assert.deepEqual(there, await measureSpots(spots));
});

test("the data drive's sizes without kesherd are the app's own walk", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-tree "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "a"), "x".repeat(12));
  const off = { config: { kesherd: { enabled: false } }, paths: { root: dir } } as never;
  assert.deepEqual(await treeSizes([dir, join(dir, "missing")], off), [12, 0]);
  assert.deepEqual(await treeSizes([], off), []);
});

test("the data drive's sizes: kesherd counts as the app does", { skip }, async (t) => {
  const { dir, s } = await setup(t);
  const paths = [join(dir, "tree"), join(dir, "outside"), join(dir, "missing")];
  assert.deepEqual(await folderSizesFromKesherd("/api/pc-health/sizes", paths.map((path) => ({ path, maxEntries: 100_000, maxMs: 4500 })), s, 6000), [3210, 5000, 0]);
  assert.deepEqual(await treeSizes(paths, s), await Promise.all(paths.map((p) => treeBytes(p))));
});

test("the Xbox games' sizes: kesherd counts as the app does", { skip }, async (t) => {
  const { dir, s } = await setup(t);
  const paths = [join(dir, "tree"), join(dir, "outside")];
  assert.deepEqual(await gameSizes(paths, s), await Promise.all(paths.map((p) => folderBytes(p))));
});
