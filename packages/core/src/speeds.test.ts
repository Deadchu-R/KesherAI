import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Speeds } from "./speeds.js";

async function makeSpeeds() {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-speeds-")), "speeds.json");
  return { file, speeds: new Speeds(file) };
}

test("Speeds.keys: the full id and the bare file name, lowercased without .gguf", () => {
  assert.deepEqual(Speeds.keys("llamacpp/Qwen3-8B-Q4_K_M.gguf"), ["llamacpp/Qwen3-8B-Q4_K_M.gguf", "qwen3-8b-q4_k_m"]);
  assert.deepEqual(Speeds.keys("Qwen3-8B-Q4_K_M"), ["Qwen3-8B-Q4_K_M", "qwen3-8b-q4_k_m"]);
  assert.deepEqual(Speeds.keys("plain-model"), ["plain-model", "plain-model"]);
});

test("Speeds: a fresh instance reports nothing for an unknown model", async () => {
  const { speeds } = await makeSpeeds();
  assert.equal(await speeds.get("llamacpp/Qwen3-8B-Q4_K_M.gguf"), undefined);
  assert.equal(await speeds.get("Qwen3-8B-Q4_K_M"), undefined);
});

test("Speeds.record: one sample is reported as-is, and found by file name too", async () => {
  const { speeds } = await makeSpeeds();
  await speeds.record("llamacpp/Qwen3-8B-Q4_K_M.gguf", 100, 1000);
  assert.deepEqual(await speeds.get("llamacpp/Qwen3-8B-Q4_K_M.gguf"), { tps: 100, n: 1 });
  assert.deepEqual(await speeds.get("Qwen3-8B-Q4_K_M.gguf"), { tps: 100, n: 1 });
  assert.deepEqual(await speeds.get("Qwen3-8B-Q4_K_M"), { tps: 100, n: 1 });
});

test("Speeds.record: later samples move the average 30% toward the new speed", async () => {
  const { speeds } = await makeSpeeds();
  await speeds.record("m.gguf", 100, 1000);
  await speeds.record("m.gguf", 200, 1000);
  assert.deepEqual(await speeds.get("m.gguf"), { tps: 130, n: 2 });
  await speeds.record("m.gguf", 200, 1000);
  assert.deepEqual(await speeds.get("m.gguf"), { tps: 151, n: 3 });
});

test("Speeds.record: zero, negative and non-finite samples are ignored", async () => {
  const { speeds } = await makeSpeeds();
  await speeds.record("m.gguf", 0, 1000);
  await speeds.record("m.gguf", 100, 0);
  await speeds.record("m.gguf", -50, 1000);
  await speeds.record("m.gguf", Number.NaN, 1000);
  await speeds.record("m.gguf", 100, Number.POSITIVE_INFINITY);
  assert.equal(await speeds.get("m.gguf"), undefined);
  await speeds.record("m.gguf", 50, 1000);
  assert.deepEqual(await speeds.get("m.gguf"), { tps: 50, n: 1 });
});

test("Speeds: a second instance reads what a previous one saved to disk", async () => {
  const { file, speeds } = await makeSpeeds();
  await speeds.record("m.gguf", 100, 1000);
  // Saved 2 s after the answer; on a busy drive the flush takes a moment more.
  for (let i = 0; i < 100 && !(await readFile(file, "utf8").catch(() => "")); i++) await new Promise((r) => setTimeout(r, 100));
  const saved = JSON.parse(await readFile(file, "utf8")) as Record<string, { tps: number; n: number; at: string }>;
  assert.equal(saved["m.gguf"]?.n, 1);
  assert.equal(saved["m.gguf"]?.tps, 100);
  assert.ok(saved["m.gguf"]?.at);
  assert.deepEqual(await new Speeds(file).get("m.gguf"), { tps: 100, n: 1 });
});

test("Speeds: a corrupt or missing file starts empty instead of throwing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-speeds-"));
  const file = join(dir, "speeds.json");
  await writeFile(file, "{not json", "utf8");
  const speeds = new Speeds(file);
  assert.equal(await speeds.get("m"), undefined);
  await speeds.record("m", 80, 1000);
  assert.deepEqual(await speeds.get("m"), { tps: 80, n: 2 });
});
