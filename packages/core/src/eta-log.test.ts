import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ETA_LOG_MAX, etaGroupStats, etaLog, loadEtaLog, logEtaRun, logEtaRuns, resetEtaLog, seedEtaLog, type EtaLogRecord } from "./eta-log.js";
import { etaAccuracy, etaOf, loadEtaMemory, resetEtaMemory, type EtaInput } from "./task-eta.js";

const rec = (id: string, over: Partial<EtaLogRecord> = {}): EtaLogRecord => ({ taskId: id, provider: "codex", kind: "code", estMs: 100, actualMs: 200, attempt: 1, outcome: "done", endedAt: 1, ...over });
const dir = (): string => mkdtempSync(join(tmpdir(), "eta-log-"));
const t0 = 1_700_000_000_000;
const input = (id: string, status: string, over: Record<string, unknown> = {}): EtaInput => ({ id, kind: "code", t: { status, runBy: "codex", startedAt: t0, ...over } as EtaInput["t"] });

test("a record keeps numbers and ids only, and survives a restart", () => {
  const d = dir();
  const f = join(d, "eta-log.json");
  loadEtaLog(f);
  logEtaRun({ ...rec("a"), title: "secret goal", path: "C:/x" } as EtaLogRecord);
  loadEtaLog(f);
  assert.equal(etaLog().length, 1);
  assert.ok(!readFileSync(f, "utf8").includes("secret"));
  resetEtaLog();
  rmSync(d, { recursive: true, force: true });
});

test("a missing or broken file starts empty", () => {
  const d = dir();
  const f = join(d, "eta-log.json");
  loadEtaLog(f);
  assert.equal(etaLog().length, 0);
  writeFileSync(f, "{broken");
  loadEtaLog(f);
  assert.equal(etaLog().length, 0);
  resetEtaLog();
  rmSync(d, { recursive: true, force: true });
});

test("only the newest 2000 are kept and one run is never recorded twice", () => {
  resetEtaLog();
  logEtaRuns(Array.from({ length: ETA_LOG_MAX + 5 }, (_, i) => rec(`t${i}`)));
  assert.equal(etaLog().length, ETA_LOG_MAX);
  assert.equal(etaLog()[0]!.taskId, "t5");
  assert.equal(logEtaRun(rec("t100")), false);
  assert.equal(logEtaRun(rec("t100", { attempt: 2 })), true);
  resetEtaLog();
});

test("an ended run is logged once; failed and stopped stay out of the history", () => {
  const d = dir();
  loadEtaMemory(join(d, "eta-memory.json"));
  etaOf([input("a", "running")], t0 + 1000);
  const ended = [input("a", "failed", { endedAt: t0 + 600_000 }), input("b", "skipped", { startedAt: t0, endedAt: t0 + 5000 })];
  etaOf(ended, t0 + 700_000);
  etaOf(ended, t0 + 800_000);
  assert.equal(etaLog().length, 2);
  assert.deepEqual(etaLog().map((r) => r.outcome).sort(), ["failed", "stopped"]);
  assert.ok(etaLog().find((r) => r.taskId === "a")!.rawEstMs! > 0);
  assert.equal(etaAccuracy().length, 0);
  resetEtaMemory();
  rmSync(d, { recursive: true, force: true });
});

test("a retried task's later run is logged too", () => {
  resetEtaMemory();
  etaOf([input("a", "failed", { endedAt: t0 + 600_000 })], t0 + 700_000);
  etaOf([input("a", "done", { startedAt: t0 + 800_000, endedAt: t0 + 900_000 })], t0 + 950_000);
  assert.deepEqual(etaLog().map((r) => r.outcome), ["failed", "done"]);
  resetEtaMemory();
});

test("the correction is learned per provider, kind and size", () => {
  resetEtaMemory();
  etaOf([input("a", "running", { size: "M" })], t0 + 1000);
  etaOf([input("a", "done", { size: "M", endedAt: t0 + 600_000 })], t0 + 700_000);
  assert.deepEqual({ ...etaAccuracy()[0]!, estMs: 0 }, { estMs: 0, actualMs: 600_000, provider: "codex", kind: "code", size: "M" });
  resetEtaMemory();
});

test("a done run enters the history and the log with its estimate and wait", () => {
  const d = dir();
  loadEtaMemory(join(d, "eta-memory.json"));
  etaOf([input("a", "running", { addedAt: t0 - 5000 })], t0 + 1000);
  etaOf([input("a", "done", { addedAt: t0 - 5000, endedAt: t0 + 600_000, size: "M" })], t0 + 700_000);
  assert.equal(etaAccuracy().length, 1);
  const r = etaLog()[0]!;
  assert.equal(r.waitedMs, 5000);
  assert.equal(r.size, "M");
  assert.equal(r.outcome, "done");
  assert.ok(r.estMs > 0);
  resetEtaMemory();
  rmSync(d, { recursive: true, force: true });
});

test("the first call seeds from finished tasks, once", () => {
  const d = dir();
  const f = join(d, "eta-memory.json");
  loadEtaMemory(f);
  etaOf([input("old", "done", { endedAt: t0 + 600_000 })], t0 + 700_000);
  assert.equal(etaLog().length, 1);
  assert.equal(etaLog()[0]!.estMs, 0);
  assert.equal(seedEtaLog([rec("zzz")]), 0);
  loadEtaMemory(f);
  assert.equal(seedEtaLog([rec("zzz")]), 0);
  assert.equal(etaLog().length, 1);
  resetEtaMemory();
  rmSync(d, { recursive: true, force: true });
});

test("stats per provider, kind and size", () => {
  const list = [
    rec("1", { actualMs: 100, estMs: 100, size: "S" }),
    rec("2", { actualMs: 200, estMs: 100, size: "S" }),
    rec("3", { actualMs: 300, estMs: 100, size: "S" }),
    rec("4", { actualMs: 900, estMs: 0, provider: "claude" }),
  ];
  const s = etaGroupStats(list);
  assert.equal(s.length, 2);
  const a = s.find((x) => x.provider === "codex")!;
  assert.deepEqual([a.size, a.runs, a.medianActualMs, a.medianRatio, a.p90ActualMs], ["S", 3, 200, 2, 300]);
  const b = s.find((x) => x.provider === "claude")!;
  assert.equal(b.size, "-");
  assert.equal(b.medianRatio, undefined);
});
