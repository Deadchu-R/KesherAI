import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Speeds } from "./speeds.js";

test("Speeds.keys keeps the model id and normalizes the file name", () => {
  assert.deepEqual(Speeds.keys("llamacpp/Example-Q4.GGUF"), ["llamacpp/Example-Q4.GGUF", "example-q4"]);
});

test("Speeds reports measured speed and sample count by model id or file name", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-speeds-"));
  t.after(() => rm(dir, { recursive: true }));
  const speeds = new Speeds(join(dir, "speeds.json"));
  const model = "llamacpp/Example-Q4";
  const fileName = "Example-Q4.GGUF";

  assert.equal(await speeds.get(model), undefined);
  await speeds.record(model, 100, 0);
  await speeds.record(model, 0, 1000);
  assert.equal(await speeds.get(model), undefined);

  await speeds.record(model, 137, 3000);
  assert.deepEqual(await speeds.get(model), { tps: 45.7, n: 1 });
  await speeds.record(model, 96, 2000);
  assert.deepEqual(await speeds.get(model), { tps: 46.4, n: 2 });
  assert.deepEqual(await speeds.get(fileName), { tps: 46.4, n: 2 });
  assert.equal(await speeds.get("llamacpp/Another-Model"), undefined);
});
