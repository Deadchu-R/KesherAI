import assert from "node:assert/strict";
import { test } from "node:test";
import { serialize } from "node:v8";
import { IpcBridge, portPair } from "./ipc-bridge.js";
import { logIpcPayload, startIdleCpuWatchdog } from "./performance-diagnostics.js";

test("IPC reports only serialized sizes above 64 KiB and labels both bridge directions", async () => {
  const previous = process.env.KESHER_IPC_LOG;
  process.env.KESHER_IPC_LOG = "1";
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const bytes = 64 * 1024;
  const overhead = serialize(new Uint8Array(bytes)).byteLength - bytes;
  const exact = new Uint8Array(bytes - overhead);
  const large = new Uint8Array(exact.length + 1);
  const [left, right] = portPair();
  const main = new IpcBridge(left, undefined, log);
  const server = new IpcBridge(right);
  try {
    assert.equal(serialize(exact).byteLength, bytes);
    assert.equal(serialize(large).byteLength, bytes + 1);
    logIpcPayload("exact", "test", exact, log);
    logIpcPayload("unsupported", "test", () => undefined, log);
    server.handle("echo", (payload) => payload);
    assert.deepEqual(await main.request("echo", large), large);
    assert.deepEqual(lines, [
      "[ipc] main → server echo 65537 bytes exceeds 65536 bytes",
      "[ipc] server → main echo 65537 bytes exceeds 65536 bytes",
    ]);
  } finally {
    main.close();
    server.close();
    if (previous === undefined) delete process.env.KESHER_IPC_LOG;
    else process.env.KESHER_IPC_LOG = previous;
  }
});

test("idle watchdog sums CPU deltas, applies a strict limit and skips invalid intervals", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let time = 0;
  let idle = 60;
  let pid = 2;
  let mainCpu = 0;
  let rendererCpu = 0;
  t.mock.method(performance, "now", () => time);
  const lines: string[] = [];
  const stop = startIdleCpuWatchdog({
    getSystemIdleTime: () => idle,
    getAppMetrics: () => [
      { pid: 1, cpu: { cumulativeCPUUsage: mainCpu } },
      { pid, cpu: { cumulativeCPUUsage: rendererCpu } },
    ],
  }, (line) => lines.push(line));
  const sample = () => {
    time += 30_000;
    t.mock.timers.tick(30_000);
  };
  sample();
  rendererCpu = 0.06;
  sample();
  mainCpu = 0.15;
  sample();
  idle = 5;
  sample();
  idle = 60;
  sample();
  pid = 3;
  sample();
  stop();
  sample();
  assert.match(lines[0] ?? "", /PASS 0\.200%/);
  assert.match(lines[1] ?? "", /FAIL 0\.500%/);
  assert.equal(lines.length, 2);
});
