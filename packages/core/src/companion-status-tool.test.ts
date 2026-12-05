import assert from "node:assert/strict";
import { test } from "node:test";
import { companionStatusTools } from "./companion-status-tool.js";

const status = { companion: { version: "0.1.2" }, app: { running: true, apiAnswering: true, version: "0.6.570" }, disk: { drive: "C:", freeBytes: 12 * 1024 ** 3 }, watchdog: { used: 1, max: 3 }, update: { phase: "idle", available: true, latest: "0.6.571" } };

test("companion_status answers in short text and opens the companion surface", async () => {
  const [tool] = companionStatusTools({ now: () => 5, status: async () => status });
  assert.equal(tool!.spec.name, "companion_status");
  assert.equal(tool!.risk, "read");
  const r = (await tool!.run({}, {} as never)) as { output: string; surface: { kind: string; data: { at: number } } };
  assert.match(r.output, /KesherAI running: true, answering: true, version 0\.6\.570/);
  assert.match(r.output, /C:: 12 GB free/);
  assert.match(r.output, /0\.6\.571 available/);
  assert.deepEqual(r.surface, { kind: "companion", data: { at: 5 } });
});

test("companion_status still answers when the Companion is not running or sends a strange shape", async () => {
  const [down] = companionStatusTools({ status: async () => undefined });
  assert.match(((await down!.run({}, {} as never)) as { output: string }).output, /not running/);
  const [odd] = companionStatusTools({ status: async () => ({ app: "x", disk: null }) });
  assert.match(((await odd!.run({}, {} as never)) as { output: string }).output, /answering: \?/);
  const [bad] = companionStatusTools({ status: () => Promise.reject(new Error("x")) });
  assert.match(((await bad!.run({}, {} as never)) as { output: string }).output, /not running/);
});
