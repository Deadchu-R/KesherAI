import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMb, nodeOnlyMemory, summarizeAppMemory } from "./app-memory.js";

const m = (pid: number, type: string, kb: number, name?: string) => ({ pid, type, ...(name ? { name } : {}), memory: { workingSetSize: kb } });

test("rows are sorted biggest first, ties by pid, with names, MB and a total", () => {
  const r = summarizeAppMemory([m(5, "Tab", 102_400), m(2, "Browser", 307_200), m(9, "Utility", 102_400, "Network Service"), m(3, "GPU", 51_200)]);
  assert.deepEqual(r.processes.map((p) => [p.pid, p.type, p.name, p.mb]), [
    [2, "Main", "Main", 300],
    [5, "Window", "Window", 100],
    [9, "Utility", "Network Service", 100],
    [3, "GPU", "GPU", 50],
  ]);
  assert.equal(r.totalMb, 550);
  assert.equal(r.source, "electron");
});

test("bad entries from the bridge are skipped, not trusted", () => {
  const r = summarizeAppMemory([null, 7, { pid: "x", type: "Tab", memory: { workingSetSize: 1 } }, { pid: 1, type: "Tab" }, { pid: 2, type: "Tab", memory: { workingSetSize: -5 } }, m(3, "Tab", 2048)]);
  assert.deepEqual(r.processes.map((p) => p.pid), [3]);
  assert.equal(r.totalMb, 2);
});

test("the Node-only fallback has one row", () => {
  const r = nodeOnlyMemory(42, 200 * 1024 * 1024);
  assert.equal(r.source, "node");
  assert.deepEqual([r.processes.length, r.processes[0]?.mb, r.totalMb], [1, 200, 200]);
});

test("sizes read as MB or GB", () => {
  assert.equal(formatMb(812.4), "812 MB");
  assert.equal(formatMb(1536), "1.5 GB");
});
