import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CleanRuns, followWorktrees } from "./clean-progress.js";
import { cleanSpotsNow, type CleanSpot } from "./pc-clean.js";
import { runDiskFixes, type FixDeps } from "./disk-fix.js";
import { diskEnv, toRec, DISK_RULES, type DiskRec } from "./disk-rules.js";

test("a run keeps the latest of each kind, per place, and ends once", () => {
  let now = 100;
  const runs = new CleanRuns(() => now);
  const place = (id: string) => ({ id, he: id, en: id });
  runs.start("caches", [place("old")]);
  const run = runs.start("caches", [place("a"), place("b"), place("c")], { total: 300 });
  run.place("a");
  run.at("/x/a");
  run.removed(100);
  run.kept("in-use");
  run.place("b");
  run.kept("program-open");
  assert.deepEqual(runs.list()[0]!.places.map((p) => p.state), ["done", "now", "waiting"]);
  assert.equal(runs.list()[0]!.now, "/x/a");
  now = 200;
  run.end();
  now = 300;
  run.end("late");
  const [v, more] = runs.list();
  assert.equal(more, undefined);
  assert.deepEqual([v!.total, v!.freed, v!.files, v!.endedAt, v!.now, v!.error], [300, 100, 1, 200, undefined, undefined]);
  assert.deepEqual(v!.places.map((p) => p.state), ["done", "skipped", "skipped"]);
  assert.deepEqual(v!.places[0]!.kept, { "in-use": 1 });
});

test("a run that was not followed tells its end as one place", () => {
  const runs = new CleanRuns();
  const run = runs.start("caches", [{ id: "a", he: "a", en: "a" }, { id: "b", he: "b", en: "b" }], { live: false });
  run.totals(50, 2);
  run.end();
  const v = runs.list()[0]!;
  assert.deepEqual([v.freed, v.places.length, v.places[0]!.state, v.places[0]!.kept["in-use"]], [50, 1, "done", 2]);
});

test("cleaning the caches reports what went and what stayed, and deletes the same", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "kesher-clean-p-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const old = new Date(Date.now() - 48 * 3_600_000);
  const fill = async (root: string) => {
    await mkdir(join(root, "inner"), { recursive: true });
    for (const f of [join(root, "old.bin"), join(root, "inner", "old.bin")]) {
      await writeFile(f, Buffer.alloc(10));
      await utimes(f, old, old);
    }
    await writeFile(join(root, "new.bin"), Buffer.alloc(5));
  };
  await fill(join(base, "a"));
  await fill(join(base, "b"));
  const spot = (dir: string): CleanSpot[] => [{ id: "x", he: "x", en: "x", noteHe: "", noteEn: "", dirs: [join(base, dir)], olderThanHours: 24 }];
  const runs = new CleanRuns();
  const run = runs.start("caches", spot("a"), { total: 20 });
  const reported = await cleanSpotsNow(["x"], spot("a"), run);
  run.end();
  assert.deepEqual(reported, await cleanSpotsNow(["x"], spot("b")));
  assert.deepEqual(await readdir(join(base, "a")), await readdir(join(base, "b")));
  const v = runs.list()[0]!;
  assert.deepEqual([v.freed, v.files, v.places[0]!.kept["too-new"]], [20, 2, 1]);
});

test("the disk fixes report each place's bytes, the quarantine move and the refusal", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "kesher-clean-d-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, "home");
  const cache = join(home, ".cache", "pip");
  const nm = join(home, "proj", "node_modules");
  await mkdir(join(cache, "http"), { recursive: true });
  await mkdir(nm, { recursive: true });
  await mkdir(join(base, "data"));
  await writeFile(join(cache, "a.whl"), Buffer.alloc(1000));
  await writeFile(join(cache, "http", "b"), Buffer.alloc(200));
  await writeFile(join(nm, "i.js"), Buffer.alloc(500));
  const e = diskEnv("linux", {}, home, join(base, "tmp"));
  const rec = (id: string, path: string): DiskRec => toRec(DISK_RULES.find((r) => r.id === id)!, path, "dir", 1, e);
  const runs = new CleanRuns();
  const chosen = [rec("pkg-cache", cache), rec("node-modules", nm), rec("pkg-cache", join(home, "gone"))];
  chosen[2]!.id = "gone";
  const run = runs.start("disk", chosen.map((c) => ({ id: c.id, he: c.path, en: c.path })));
  const d: FixDeps = { dataRoot: join(base, "data"), e, report: run };
  const r = await runDiskFixes(chosen, true, d);
  run.end();
  const v = runs.list()[0]!;
  assert.equal(v.freed, r.freed);
  assert.deepEqual([v.freed, v.moved, v.files], [1200, 500, 3]);
  assert.deepEqual(v.places.map((p) => [p.state, p.freed, p.moved]), [["done", 1200, 0], ["done", 0, 500], ["skipped", 0, 0]]);
  assert.equal(v.places[2]!.kept.refused, 1);
});

test("a worktree cleanup is recorded only once a folder is about to go, and counts folders", () => {
  const runs = new CleanRuns();
  const quiet = followWorktrees(2, runs);
  quiet.end();
  assert.equal(runs.list().length, 0);
  const p = followWorktrees(2, runs);
  p.onStart("/w/one");
  p.removed();
  p.onStart("/w/two");
  p.failed("/w/two", "busy");
  p.failed("/w/two", "busy");
  p.end();
  const v = runs.list()[0]!;
  assert.deepEqual([v.count, v.files, v.places[0]!.kept["in-use"], v.total], [2, 1, 1, undefined]);
});
