import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FolderRegistry, SIZE_FRESH_MS } from "./folder-registry.js";
import { readHealth } from "./pc-health.js";

async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "kesher-folders-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "work", "a");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "f.txt"), "12345");
  return { root, dir };
}
const info = { kind: "task-folder", creator: "test", task: "t1", branch: "kesher/a" } as const;

test("a folder is measured when its task ends, and believed only while nothing changed", async (t) => {
  const { root, dir } = await temp(t);
  let now = Date.now() + 1000;
  const reg = new FolderRegistry(root, () => now);
  await reg.created(dir, info);
  assert.equal((await reg.list())[0]!.status, "in use");
  assert.equal(await reg.sizeOf(dir), undefined);
  await reg.ended(dir, "keep");
  assert.equal(await reg.sizeOf(dir), 5);
  now += SIZE_FRESH_MS + 1;
  assert.equal(await reg.sizeOf(dir), undefined, "too old");
  now -= SIZE_FRESH_MS;
  const later = new Date(now + 60_000);
  await utimes(dir, later, later);
  assert.equal(await reg.sizeOf(dir), undefined, "changed since");
});

test("merged makes an ended folder rebuildable, never one in use; removal forgets it and what is inside", async (t) => {
  const { root, dir } = await temp(t);
  const reg = new FolderRegistry(root);
  await reg.created(dir, info);
  await reg.merged("kesher/a");
  assert.equal((await reg.list())[0]!.status, "in use");
  await reg.ended(dir, "keep");
  await reg.merged("kesher/a");
  assert.equal((await reg.list())[0]!.status, "rebuildable");
  await reg.removed(join(root, "work"));
  assert.deepEqual(await reg.list(), []);
});

test("a size measured while the folder was taken into use again is dropped", async (t) => {
  const { root, dir } = await temp(t);
  let now = 1000;
  const reg: FolderRegistry = new FolderRegistry(root, () => ++now, async () => {
    await reg.created(dir, info);
    return 99;
  });
  await reg.ended(dir, "keep");
  const [e] = await reg.list();
  assert.equal(e!.status, "in use");
  assert.equal(e!.size, undefined);
});

test("a damaged file is empty and then written again; a missing data folder is not made", async (t) => {
  const { root, dir } = await temp(t);
  const reg = new FolderRegistry(root);
  await writeFile(join(root, "folders.json"), '{"folders":[');
  assert.deepEqual(await reg.list(), []);
  await reg.built(dir, { creator: "test" });
  assert.equal(JSON.parse(await readFile(join(root, "folders.json"), "utf8")).folders[0].status, "rebuildable");
  const gone = new FolderRegistry(join(root, "no"));
  await gone.created(dir, info);
  await assert.rejects(readFile(join(root, "no", "folders.json")));
});

test("PC Health takes a known size and walks only the rest", async (t) => {
  const { root } = await temp(t);
  const asked: string[] = [];
  const r = await readHealth({
    dataRoot: root,
    known: async (path) => (path === join(root, "work") ? 200 * 1024 ** 2 : undefined),
    sizes: async (dirs) => dirs.map((d) => (asked.push(d.path), 1)),
  });
  assert.equal(r.kesher[0]!.bytes, 200 * 1024 ** 2);
  assert.ok(!asked.includes(join(root, "work")));
});
