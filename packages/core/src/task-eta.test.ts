import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { defaultLanes, etaAccuracy, etaOf, loadEtaMemory, resetEtaMemory, type EtaInput } from "./task-eta.js";
import { rmRetry } from "./test-util.js";

const now = 1_000_000;
const queued: EtaInput = { id: "task-1", t: { status: "queued", runBy: "codex" }, kind: "code", queuePos: 1 };

afterEach(resetEtaMemory);

test("defaultLanes gives GhostCLI and Codex three lanes and other providers one", () => {
  assert.equal(defaultLanes("ghostcli"), 3);
  assert.equal(defaultLanes("codex"), 3);
  assert.equal(defaultLanes("claude"), 1);
  assert.equal(defaultLanes("unknown"), 1);
});

test("etaOf returns empty estimates for an empty task list", () => {
  assert.deepEqual(etaOf([], now), { tasks: new Map(), categories: [], runMinutes: new Map() });
});

test("etaOf estimates a single queued task", () => {
  const { tasks, runMinutes } = etaOf([queued], now);
  assert.equal(tasks.size, 1);
  const estimate = tasks.get(queued.id);
  const minutes = runMinutes.get(queued.id);
  assert.ok(estimate);
  assert.ok(minutes !== undefined && minutes > 0);
  assert.equal(estimate.etaAt, now + minutes * 60_000);
});

test("etaOf fills the provider's lanes in queue order", () => {
  const inputs = [4, 2, 7, 1, 6, 3, 5].map((queuePos) => ({ ...queued, id: `task-${queuePos}`, queuePos }));
  const { tasks } = etaOf(inputs, now);
  assert.equal(tasks.size, inputs.length);

  const first = tasks.get("task-1");
  assert.ok(first && first.etaAt > now);
  const runTime = first.etaAt - now;
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((queuePos) => tasks.get(`task-${queuePos}`)?.etaAt),
    [1, 1, 1, 2, 2, 2, 3].map((runs) => now + runs * runTime),
  );
});

test("resetEtaMemory clears recorded accuracy", () => {
  const startedAt = now;
  const endedAt = startedAt + 5 * 60_000;
  etaOf([{ ...queued, t: { ...queued.t, status: "running", startedAt } }], startedAt);
  etaOf([{ ...queued, t: { ...queued.t, status: "done", startedAt, endedAt } }], endedAt);
  assert.equal(etaAccuracy().length, 1);

  resetEtaMemory();

  assert.deepEqual(etaAccuracy(), []);
});

test("loadEtaMemory tolerates a missing file and malformed JSON", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-task-eta-"));
  t.after(() => rmRetry(dir));
  const file = join(dir, "eta-memory.json");

  assert.doesNotThrow(() => loadEtaMemory(file));
  assert.deepEqual(etaAccuracy(), []);

  await writeFile(file, "{", "utf8");
  assert.doesNotThrow(() => loadEtaMemory(file));
  assert.deepEqual(etaAccuracy(), []);
});
