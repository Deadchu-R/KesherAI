import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GameExitWatcher, GameSaveStore, hashFolder } from "./game-saves.js";

test("closing a tracked game snapshots its saves with a SHA-256 and keeps rolling versions", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-gs-"));
  const saveDir = join(base, "saves");
  await mkdir(saveDir);
  await writeFile(join(saveDir, "a.sav"), "one");
  const store = new GameSaveStore(join(base, "store"));
  const profile = await store.saveProfile({ id: "g1", name: "G", processName: "game.exe", saveDir, keep: 2 });

  let procs = ["game.exe"];
  const done: string[] = [];
  const w = new GameExitWatcher(store, async () => procs, { settleMs: 10, onSnapshot: (m) => void done.push(m.sha256) });
  await w.tick();
  assert.equal((await store.listSnapshots("g1")).length, 0, "nothing while the game runs");
  procs = [];
  await w.tick();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(done.length, 1);
  assert.equal(done[0], (await hashFolder(saveDir)).sha256);

  await store.snapshot(profile, new Date(Date.now() + 1000));
  await store.snapshot(profile, new Date(Date.now() + 2000));
  assert.equal((await store.listSnapshots("g1")).length, 2, "only the newest two are kept");
  w.stop();
});

test("a restart inside the settle delay cancels the snapshot", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-gs-"));
  const saveDir = join(base, "saves");
  await mkdir(saveDir);
  await writeFile(join(saveDir, "a.sav"), "x");
  const store = new GameSaveStore(join(base, "store"));
  await store.saveProfile({ id: "g2", name: "G", processName: "g.exe", saveDir });
  let procs = ["g.exe"];
  const w = new GameExitWatcher(store, async () => procs, { settleMs: 50 });
  await w.tick();
  procs = [];
  await w.tick();
  procs = ["g.exe"];
  await w.tick();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await store.listSnapshots("g2")).length, 0);
  w.stop();
});
