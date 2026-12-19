import { test } from "node:test";
import assert from "node:assert/strict";
import { IPC_PAYLOAD_WARN_BYTES, bigPayloadLine, idleCpuCheck, payloadBytes, watchIdleCpu } from "./perf-watch.js";

test("payloadBytes: strings as UTF-16, binary by length, nested objects counted once", () => {
  assert.equal(payloadBytes("abcd"), 8);
  assert.equal(payloadBytes(new Uint8Array(1000)), 1000);
  const shared = { s: "xx" };
  assert.equal(payloadBytes({ a: shared, b: shared }), 2 + 2 + 2 + 4);
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(payloadBytes(loop), 8);
});

test("payloadBytes: stops counting past stopAt", () => {
  const big = Array.from({ length: 10_000 }, () => "x".repeat(100));
  assert.ok(payloadBytes(big, 1000) < 2000);
});

test("bigPayloadLine: flags payloads over 64 KB, not those at or under it", () => {
  assert.equal(bigPayloadLine("send", "pane", new Uint8Array(IPC_PAYLOAD_WARN_BYTES)), undefined);
  assert.equal(bigPayloadLine("send", "pane", { text: "small" }), undefined);
  const line = bigPayloadLine("receive", "frame", { png: new Uint8Array(IPC_PAYLOAD_WARN_BYTES + 1) });
  assert.match(line ?? "", /^\[perf\] ipc big receive "frame" >64 KB/);
});

test("idleCpuCheck: under 0.5% is ok, at or over it is flagged", () => {
  assert.deepEqual(idleCpuCheck([0.1, 0.2, Number.NaN, -1]).ok, true);
  assert.equal(idleCpuCheck([0.3, 0.2]).ok, false);
  assert.match(idleCpuCheck([0.04]).line, /^\[perf\] idle cpu=0\.04% ok \(limit 0\.5%\)$/);
  assert.match(idleCpuCheck([2]).line, /over/);
});

test("watchIdleCpu: writes over-limit samples always, ok ones once per idle stretch, nothing while busy", async () => {
  const samples = [[0], [0.1], [0.1], [3], [0.1]];
  let idle = true;
  const lines: string[] = [];
  const stop = watchIdleCpu({ cpu: () => samples.shift() ?? [0], idle: () => idle, write: (l) => lines.push(l), everyMs: 5 });
  await new Promise((r) => setTimeout(r, 60));
  idle = false;
  stop();
  assert.ok(lines.length >= 3, lines.join("\n"));
  assert.match(lines[0]!, /ok/);
  assert.match(lines[1]!, /over/);
  assert.match(lines[2]!, /ok/);
});
