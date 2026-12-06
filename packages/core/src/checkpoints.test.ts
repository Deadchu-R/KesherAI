import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checkpoints, storeIdFor, type CheckpointOptions } from "./checkpoints.js";

const PLENTY = async () => 1e12;
const DAY = 86_400_000;
/** A checkpoints folder with plenty of (pretend) free space, unless the test says otherwise. */
const make = async (opts: CheckpointOptions = {}) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-cps-"));
  return { dir, cps: new Checkpoints(dir, { freeBytes: PLENTY, pruneExpire: "now", minGapMs: 0, ...opts }) };
};
const count = (store: string) => Object.fromEntries(execFileSync("git", ["--git-dir", store, "count-objects", "-v"]).toString().trim().split("\n").map((l) => l.split(": ")));

test("checkpoints save the folder and restore it (and the restore can be undone)", async (t) => {
  const { cps } = await make();
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(ws, "a.cs"), "class A {}\n");
  await mkdir(join(ws, "Library"));
  await writeFile(join(ws, "Library", "big.cache"), "x");
  const first = (await cps.snapshot("conv-1", ws, "Add a player"))!;
  // The agent changes a file and adds one.
  await writeFile(join(ws, "a.cs"), "class A { void Jump() {} }\n");
  await writeFile(join(ws, "b.cs"), "class B {}\n");
  const second = (await cps.snapshot("conv-1", ws, "Now add enemies"))!;
  assert.equal(second.files, 2);
  const before = await cps.restore("conv-1", ws, first.id);
  assert.equal(await readFile(join(ws, "a.cs"), "utf8"), "class A {}\n");
  assert.equal(existsSync(join(ws, "b.cs")), false, "files added later are removed");
  assert.ok(existsSync(join(ws, "Library", "big.cache")), "Unity's Library folder is never touched");
  // Undo the restore.
  await cps.restore("conv-1", ws, before!.id);
  assert.match(await readFile(join(ws, "a.cs"), "utf8"), /Jump/);
  assert.ok(existsSync(join(ws, "b.cs")));
  assert.ok(!existsSync(join(ws, ".git")), "the project's own git is not created or touched");
  assert.equal((await cps.list("conv-1")).length, 4);
});

test("chats on one folder share one store: identical files are stored once", async (t) => {
  const { dir, cps } = await make();
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  for (let i = 0; i < 20; i++) await writeFile(join(ws, `f${i}.txt`), `file ${i}\n`.repeat(50));
  await cps.snapshot("chat-a", ws, "one");
  const store = join(dir, "shared", `${storeIdFor(ws)}.git`);
  const first = Number(count(store).count);
  await cps.snapshot("chat-b", ws, "two");
  assert.deepEqual(await readdir(join(dir, "shared")), [`${storeIdFor(ws)}.git`], "one store for the folder");
  assert.ok(Number(count(store).count) - first <= 1, "the second chat added only its commit");
  assert.equal((await cps.list("chat-b")).length, 1);
  assert.equal((await cps.list("chat-a")).length, 1);
});

test("a store is packed, not left with loose objects", async (t) => {
  const { dir, cps } = await make();
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  for (let i = 0; i < 30; i++) await writeFile(join(ws, `f${i}.txt`), `file ${i}\n`);
  await cps.snapshot("c", ws, "x");
  const sid = storeIdFor(ws);
  assert.ok(Number(count(join(dir, "shared", `${sid}.git`)).count) > 20);
  await cps.compact(sid, true);
  const c = count(join(dir, "shared", `${sid}.git`));
  assert.equal(Number(c.count), 0);
  assert.ok(Number(c["in-pack"]) > 20);
});

test("files over the size limit and engine caches are skipped", async (t) => {
  let now = Date.now();
  const { cps } = await make({ bigFileBytes: 1000, now: () => now });
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(ws, "small.txt"), "hi");
  await writeFile(join(ws, "huge.gguf"), "x".repeat(5000));
  await writeFile(join(ws, "game.pak"), "x");
  await mkdir(join(ws, "DerivedDataCache"));
  await writeFile(join(ws, "DerivedDataCache", "a.ddc"), "x");
  const cp = (await cps.snapshot("c", ws, "x"))!;
  const sid = storeIdFor(ws);
  const dir = (cps as unknown as { dir: string }).dir;
  const files = execFileSync("git", ["--git-dir", join(dir, "shared", `${sid}.git`), "ls-tree", "-r", "--name-only", cp.id]).toString().trim().split("\n");
  assert.deepEqual(files, ["small.txt"]);
  // A file that grows past the limit later leaves the next checkpoint.
  await writeFile(join(ws, "small.txt"), "y".repeat(5000));
  now += 61 * 60_000;
  const later = (await cps.snapshot("c", ws, "grown"))!;
  const after = execFileSync("git", ["--git-dir", join(dir, "shared", `${sid}.git`), "ls-tree", "-r", "--name-only", later.id]).toString().trim();
  assert.equal(after, "", "a file that grew past the limit is dropped from the next checkpoint");
});

test("no checkpoint is taken when the drive is nearly full, and the owner is told once", async () => {
  let told = 0;
  const { cps } = await make({ freeBytes: async () => 5e9, onLowSpace: () => told++ });
  if (!(await cps.hasGit())) return;
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(ws, "a.txt"), "a");
  assert.equal(await cps.snapshot("c", ws, "x"), undefined);
  assert.equal(await cps.snapshot("c", ws, "y"), undefined);
  assert.equal(told, 1);
  assert.equal((await cps.list("c")).length, 0);
});

test("retention: old checkpoints, old per-chat stores and deleted chats' stores are removed", async (t) => {
  let now = Date.now() - 10 * DAY;
  const { dir, cps } = await make({ now: () => now, retentionDays: () => 7 });
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(ws, "a.txt"), "old");
  await cps.snapshot("keep-chat", ws, "ten days ago");
  await cps.snapshot("gone-chat", ws, "ten days ago");
  now += 10 * DAY;
  await writeFile(join(ws, "a.txt"), "new");
  await cps.snapshot("keep-chat", ws, "today");
  // Stores from before the shared layout: one old, one fresh.
  for (const [name, age] of [["old-legacy", 10], ["fresh-legacy", 1]] as const) {
    await mkdir(join(dir, `${name}.git`), { recursive: true });
    const f = join(dir, `${name}.git`, "kesher-checkpoints.json");
    await writeFile(f, "[]");
    const when = new Date(now - age * DAY);
    await utimes(f, when, when);
  }
  const r = await cps.cleanup(() => ["keep-chat", "fresh-legacy"]);
  assert.ok(r.removed >= 3);
  const left = await cps.list("keep-chat");
  assert.deepEqual(left.map((c) => c.label), ["today"]);
  assert.equal((await cps.list("gone-chat")).length, 0);
  assert.deepEqual((await readdir(dir)).filter((d) => d.endsWith(".git")), ["fresh-legacy.git"]);
  // Its ref is gone from the store, the kept one stays.
  const refs = execFileSync("git", ["--git-dir", join(dir, "shared", `${storeIdFor(ws)}.git`), "for-each-ref", "refs/kesher/"]).toString().trim().split("\n");
  assert.equal(refs.length, 1);
  assert.match(refs[0]!, /keep-chat/);
});

test("size cap: the oldest checkpoints go first, the newest of each chat stays", async (t) => {
  let now = Date.now() - 4 * DAY;
  const { cps } = await make({ now: () => now, maxBytes: () => 1 });
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  for (let i = 0; i < 4; i++) {
    await writeFile(join(ws, "a.txt"), `version ${i}\n`.repeat(100));
    await cps.snapshot("c", ws, `v${i}`);
    now += DAY;
  }
  assert.equal((await cps.list("c")).length, 4);
  await cps.cleanup();
  const left = await cps.list("c");
  assert.deepEqual(left.map((c) => c.label), ["v3"]);
  // The newest still restores.
  await writeFile(join(ws, "a.txt"), "changed");
  await cps.restore("c", ws, left[0]!.id);
  assert.match(await readFile(join(ws, "a.txt"), "utf8"), /version 3/);
});

test("checkpoints from before the shared stores can still be listed and restored", async (t) => {
  const { dir, cps } = await make();
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(ws, "a.txt"), "v1");
  // Build an old-style store by hand.
  const store = join(dir, "old-chat.git");
  const env = { ...process.env, GIT_DIR: store, GIT_WORK_TREE: ws, GIT_AUTHOR_NAME: "k", GIT_AUTHOR_EMAIL: "k@k", GIT_COMMITTER_NAME: "k", GIT_COMMITTER_EMAIL: "k@k" };
  execFileSync("git", ["init", "-q"], { env });
  execFileSync("git", ["add", "-A", "."], { env });
  execFileSync("git", ["commit", "-q", "-m", "old"], { env });
  const id = execFileSync("git", ["rev-parse", "HEAD"], { env }).toString().trim();
  await writeFile(join(store, "kesher-checkpoints.json"), JSON.stringify([{ id, label: "old", at: new Date().toISOString(), files: 1 }]));
  assert.equal(await cps.has("old-chat", id), true);
  await writeFile(join(ws, "a.txt"), "v2");
  await writeFile(join(ws, "b.txt"), "new");
  await cps.restore("old-chat", ws, id);
  assert.equal(await readFile(join(ws, "a.txt"), "utf8"), "v1");
  assert.equal(existsSync(join(ws, "b.txt")), false);
});

test("a checkpoint right after the last one points at it; one chat's checkpoints run one at a time; a restore always scans", async (t) => {
  let now = Date.now();
  const { cps } = await make({ minGapMs: 10_000, now: () => now });
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(ws, "a.txt"), "1");
  // Two asks at once for the same chat: the second waits for the first and shares its state (no second scan).
  const [a, b] = await Promise.all([cps.snapshot("c", ws, "one"), cps.snapshot("c", ws, "two")]);
  assert.equal(b!.id, a!.id);
  assert.equal(b!.files, 0);
  await writeFile(join(ws, "a.txt"), "2");
  now += 11_000;
  const c = (await cps.snapshot("c", ws, "three"))!;
  assert.notEqual(c.id, a!.id, "after the gap the folder is scanned again");
  assert.deepEqual((await cps.list("c")).map((x) => x.label), ["one", "two", "three"]);
  // Within the gap, a restore still saves the current state first, so it can be undone.
  await writeFile(join(ws, "a.txt"), "3");
  const before = (await cps.restore("c", ws, a!.id))!;
  assert.equal(await readFile(join(ws, "a.txt"), "utf8"), "1");
  await cps.restore("c", ws, before.id);
  assert.equal(await readFile(join(ws, "a.txt"), "utf8"), "3");
});
