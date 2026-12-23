import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { quotaCostRecorder } from "./claude-quota-cost.js";
import { etaAccuracy, etaOf, loadEtaMemory, resetEtaMemory, type EtaInput } from "./task-eta.js";

const t0 = 1_800_000_000_000;

test("the estimate-against-actual records and the quota history survive a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eta-"));
  const file = join(dir, "eta.json");
  const task = (status: string, extra: object = {}) => ({ id: "t1", kind: "code", t: { status, runBy: "claude", startedAt: t0, ...extra } }) as unknown as EtaInput;
  resetEtaMemory();
  loadEtaMemory(file);
  etaOf([task("running")], t0 + 1000);
  resetEtaMemory();
  loadEtaMemory(file);
  etaOf([task("done", { endedAt: t0 + 600_000 })], t0 + 700_000);
  resetEtaMemory();
  loadEtaMemory(file);
  assert.equal(etaAccuracy().length, 1);
  assert.equal(etaAccuracy()[0]!.actualMs, 600_000);
  resetEtaMemory();

  const hist = join(dir, "quota-history.json");
  const reading = (at: number, used: number) => ({ at, fiveHour: { usedPercentage: used, resetsAt: t0 + 5 * 3_600_000 } });
  const running = [{ runBy: "claude", status: "running", startedAt: t0 }];
  quotaCostRecorder(hist)(reading(t0, 10), running, t0);
  const m = quotaCostRecorder(hist)(reading(t0 + 3_600_000, 18), running, t0 + 3_600_000);
  assert.equal(m.fiveHour.pctPerAgentHour, 8);
  await rm(dir, { recursive: true, force: true });
});
