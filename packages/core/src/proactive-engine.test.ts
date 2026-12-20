import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ProactiveEngine, readDigests } from "./proactive-engine.js";

test("a job interrupted by a restart resumes from its checkpoint and posts a digest", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proactive-"));
  const file = join(dir, "proactive.json");
  try {
    // First run: the job saves step 2, then the app "dies" (the handler never ends).
    const a = new ProactiveEngine(file);
    a.register("count", async (_job, checkpoint) => {
      await checkpoint(2, { seen: ["a", "b"] });
      return new Promise<string>(() => undefined);
    });
    const job = await a.begin("count", "Count things");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(a.jobs()[0]!.step, 2);

    // Second run: a new engine reads the file and resumes at step 2.
    let startedAt = -1;
    const b = new ProactiveEngine(file);
    b.register("count", async (j, checkpoint) => {
      startedAt = j.step;
      await checkpoint(3, { seen: [...(j.data.seen as string[]), "c"] });
      return "3 things";
    });
    await b.start();
    b.stop();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(startedAt, 2);
    const digests = await readDigests(file);
    assert.equal(digests[0]!.kind, "job");
    assert.match(digests[0]!.title, /^Done: Count things/);
    assert.match(digests[0]!.body, /resumed 1× from step 3/);
    assert.equal(job.id, b.jobs()[0]!.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a job with no handler fails with a digest, not a loop", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proactive-"));
  const file = join(dir, "proactive.json");
  try {
    const a = new ProactiveEngine(file);
    await a.begin("gone", "Nothing runs this");
    await new Promise((r) => setTimeout(r, 20));
    assert.match((await readDigests(file))[0]!.title, /^Failed:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the daily reflection is posted once a day, in the evening, only when something ran", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proactive-"));
  const file = join(dir, "proactive.json");
  try {
    const evening = new Date(2026, 11, 20, 21, 0).getTime();
    let t = new Date(2026, 11, 20, 9, 0).getTime();
    const e = new ProactiveEngine(file, { runs: () => [{ id: "r", taskId: "t", name: "Morning news", convId: "c", at: evening - 3_600_000, status: "ok", excerpt: "all quiet" }] }, () => t);
    assert.equal(await e.reflect(), undefined);
    t = evening;
    const d = await e.reflect();
    assert.match(d!.body, /Morning news: ok — all quiet/);
    assert.equal(await e.reflect(), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
