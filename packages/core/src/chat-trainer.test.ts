import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatTrainer } from "./chat-trainer.js";
import { TrainingRunner, type RunJob } from "./training-runner.js";

/** A trainer whose "python" is a shell script: `body` runs with the out folder in $OUT. */
async function setup(body: string) {
  const root = await mkdtemp(join(tmpdir(), "chat-trainer-"));
  const engine = join(root, "engine");
  await mkdir(join(engine, "venv", "bin"), { recursive: true });
  const python = join(engine, "venv", "bin", "python");
  await writeFile(python, `#!/bin/sh\nOUT=$(printf '%s' "$2" | sed 's/.*"out":"\\([^"]*\\)".*/\\1/')\n${body}\n`);
  await chmod(python, 0o755);
  await mkdir(join(root, "datasets"), { recursive: true });
  await writeFile(join(root, "datasets", "mine.jsonl"), "{}\n");
  const trainer = new ChatTrainer(engine, { uv: async () => "uv", modelsDir: () => join(root, "models") });
  const runner = new TrainingRunner({
    hardware: async () => ({ vramGb: 24, gameRunning: false, engines: {} }),
    categoryDir: () => join(root, "models", "chat"),
    datasetRoot: () => join(root, "datasets"),
    workRoot: () => join(root, "work"),
    runners: { "chat-lora": trainer.asRunner() },
  });
  const start = async () => (await runner.start({ kind: "chat-lora", name: "mine", dataset: join(root, "datasets", "mine.jsonl") })) as RunJob;
  const settled = async (job: RunJob) => {
    for (let i = 0; i < 400 && (job.status === "running" || trainer.running()); i++) await new Promise((r) => setTimeout(r, 10));
  };
  return { root, trainer, start, settled };
}

const skip = process.platform === "win32";

test("chat trainer on the generic runner: the GGUF lands with the chat models", { skip }, async () => {
  const t = await setup('mkdir -p "$OUT/gguf" && echo x > "$OUT/gguf/model.gguf"');
  try {
    const job = await t.start();
    await t.settled(job);
    assert.equal(job.status, "done", job.message);
    assert.deepEqual(await readdir(join(t.root, "models", "chat")), ["mine.gguf"]);
    assert.equal(t.trainer.status().phase, "done");
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("chat trainer: stop ends the running training", { skip }, async () => {
  const t = await setup("exec sleep 30");
  try {
    const job = await t.start();
    for (let i = 0; i < 400 && !t.trainer.running(); i++) await new Promise((r) => setTimeout(r, 10));
    t.trainer.stop();
    await t.settled(job);
    assert.equal(job.status, "error");
    assert.equal(t.trainer.running(), false);
    assert.equal(t.trainer.status().message, "Stopped.");
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});
