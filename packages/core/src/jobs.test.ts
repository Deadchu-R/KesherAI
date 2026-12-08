import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore } from "./jobs.js";

test("a job runs detached, its output and exit code are read back, and it is found again by key", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-"));
  const jobs = new JobStore(dir);
  const rec = await jobs.start("build:x", "sh", ["-c", "echo hello; exit 3"]);
  const s = await jobs.wait(rec, { timeoutMs: 10_000 });
  assert.equal(s.state, "done");
  assert.equal(s.code, 3);
  assert.match(s.output, /hello/);
  // A new store (KesherAI restarted) finds the same job.
  const again = await new JobStore(dir).find("build:x");
  assert.equal(again?.id, rec.id);
  assert.equal(again?.code, 3);
});

test("a running job is reported as running, and stop ends it", { skip: process.platform === "win32" }, async () => {
  const jobs = new JobStore(await mkdtemp(join(tmpdir(), "kesher-jobs-")));
  const rec = await jobs.start("long", "sleep", ["30"]);
  assert.equal((await jobs.state(rec)).state, "running");
  assert.equal((await jobs.running()).length, 1);
  jobs.stop(rec);
  const s = await jobs.wait(rec, { timeoutMs: 5000 });
  assert.notEqual(s.state, "running");
});

test("running() reads only the end of a live job's log and skips jobs whose process is gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-tail-"));
  try {
    const jobs = new JobStore(dir);
    const rec = (id: string, pid: number | undefined, startedAt: string) => ({ id, key: `k-${id}`, file: "x", args: [], log: join(dir, `${id}.log`), ...(pid ? { pid } : {}), startedAt });
    // A live job (this test's own process) with a big log and no exit marker yet.
    await writeFile(join(dir, "live.json"), JSON.stringify(rec("live", process.pid, "2026-12-08T10:00:00Z")));
    await writeFile(join(dir, "live.log"), "line\n".repeat(400_000));
    // A live job whose log already ends with the marker (the process may still be closing).
    await writeFile(join(dir, "ended.json"), JSON.stringify(rec("ended", process.pid, "2026-12-08T09:00:00Z")));
    await writeFile(join(dir, "ended.log"), "built\n".repeat(10_000) + "__KESHER_EXIT__ 0\n");
    // A job without a process.
    await writeFile(join(dir, "gone.json"), JSON.stringify(rec("gone", undefined, "2026-12-08T11:00:00Z")));
    const r = await jobs.running();
    assert.deepEqual(r.map((j) => [j.id, j.state, j.output]), [["live", "running", ""]]);
    // The full reading still has the log.
    assert.equal((await jobs.find("k-ended"))?.state, "done");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
