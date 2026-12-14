import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KIND_SPECS, TrainingRunner, supportFor, type Hardware, type TrainRunner } from "./training-runner.js";
import { canSymlink, NO_SYMLINK } from "./test-utils.js";

const hw = (over: Partial<Hardware> = {}): Hardware => ({ vramGb: 12, gameRunning: false, engines: { embeddings: true, "chat-lora": true }, ...over });

async function setup(runner?: TrainRunner, hardware: Hardware = hw()) {
  const root = await mkdtemp(join(tmpdir(), "kesher-trun-"));
  const datasets = join(root, "datasets");
  await mkdir(datasets, { recursive: true });
  await writeFile(join(datasets, "pairs.jsonl"), "{}\n");
  const r = new TrainingRunner({
    hardware: async () => hardware,
    categoryDir: (c) => join(root, "cat", c),
    datasetRoot: () => datasets,
    workRoot: () => join(root, "work"),
    runners: runner ? { embeddings: runner } : {},
  });
  return { r, root, datasets, dataset: join(datasets, "pairs.jsonl") };
}
const done = async (r: TrainingRunner) => { while (r.list()[0]?.status === "running") await new Promise((x) => setTimeout(x, 5)); return r.list()[0]!; };

test("supportFor names every blocker: card too small, no trainer, a game running", () => {
  const s = supportFor(KIND_SPECS.embeddings, { vramGb: 4, gameRunning: true, engines: {} });
  assert.deepEqual(s.blockers, ["gpu", "engine", "game"]);
  assert.equal(supportFor(KIND_SPECS.embeddings, hw()).supported, true);
});

test("a kind without a trainer is not supported, and a dry run changes nothing", async () => {
  const { r, root, dataset } = await setup();
  const cat = await r.catalog();
  assert.deepEqual(cat.find((k) => k.id === "embeddings")!.support.blockers, ["engine"]);
  const plan = await r.start({ kind: "embeddings", name: "My Docs", dataset, dryRun: true });
  assert.equal("steps" in plan && plan.name, "my-docs");
  assert.deepEqual(await readdir(root), ["datasets"]);
  await assert.rejects(r.start({ kind: "embeddings", name: "x", dataset }), /cannot train this now/);
});

test("a fake trainer's result is plugged into its category, never overwriting", async () => {
  const fake: TrainRunner = { run: async ({ workDir, log }) => { log("step 1"); const f = join(workDir, "out.gguf"); await writeFile(f, "x"); return f; } };
  const { r, root, dataset } = await setup(fake);
  await r.start({ kind: "embeddings", name: "docs", dataset });
  const j = await done(r);
  assert.equal(j.status, "done");
  assert.equal(j.file, "docs.gguf");
  assert.deepEqual(j.log, ["step 1"]);
  await r.start({ kind: "embeddings", name: "docs", dataset });
  assert.equal((await done(r)).file, "docs-2.gguf");
  assert.deepEqual((await readdir(join(root, "cat", "knowledge"))).sort(), ["docs-2.gguf", "docs.gguf"]);
});

test("a result outside the work folder or of the wrong type is refused", async () => {
  const outside = await mkdtemp(join(tmpdir(), "kesher-trun-out-"));
  await writeFile(join(outside, "evil.gguf"), "x");
  const { r, dataset } = await setup({ run: async () => join(outside, "evil.gguf") });
  await r.start({ kind: "embeddings", name: "a", dataset });
  assert.match((await done(r)).message!, /outside its work folder/);
  const wrong = await setup({ run: async ({ workDir }) => { const f = join(workDir, "x.exe"); await writeFile(f, "x"); return f; } });
  await wrong.r.start({ kind: "embeddings", name: "a", dataset: wrong.dataset });
  assert.match((await done(wrong.r)).message!, /expected/);
});

test("a dataset outside the datasets folder (also through a link) and a game are refused", { skip: !(await canSymlink()) && NO_SYMLINK }, async () => {
  const fake: TrainRunner = { run: async () => "" };
  const { r, root, dataset } = await setup(fake);
  const secret = join(root, "secret.jsonl");
  await writeFile(secret, "{}");
  assert.deepEqual((await r.plan({ kind: "embeddings", name: "a", dataset: secret })).problems, ["dataset"]);
  await symlink(secret, join(root, "datasets", "link.jsonl"));
  assert.deepEqual((await r.plan({ kind: "embeddings", name: "a", dataset: join(root, "datasets", "link.jsonl") })).problems, ["dataset"]);
  const g = await setup(fake, hw({ gameRunning: true }));
  await assert.rejects(g.r.start({ kind: "embeddings", name: "a", dataset: g.dataset }), /game/);
  assert.equal((await r.plan({ kind: "embeddings", name: "", dataset })).problems[0], "name");
});

test("one job at a time, and stop marks the job stopped", async () => {
  const slow: TrainRunner = { run: ({ signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))) };
  const { r, dataset } = await setup(slow);
  await r.start({ kind: "embeddings", name: "a", dataset });
  await assert.rejects(r.start({ kind: "embeddings", name: "b", dataset }), /already running/);
  r.stop();
  assert.equal((await done(r)).status, "stopped");
});

test("names of the object's own machinery are not kinds of training", async () => {
  const { r, dataset } = await setup();
  for (const kind of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    await assert.rejects(r.start({ kind: kind as never, name: "x", dataset, dryRun: true }), /Unknown kind/);
  }
});

test("a step count that is not a number falls back to the default", async () => {
  let steps = 0;
  const fake: TrainRunner = { run: async (c) => { steps = c.steps; const f = join(c.workDir, "out.gguf"); await writeFile(f, "x"); return f; } };
  const { r, dataset } = await setup(fake);
  await r.start({ kind: "embeddings", name: "nan", dataset, steps: Number.NaN });
  await done(r);
  assert.equal(steps, 600);
});
