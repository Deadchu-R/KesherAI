import { test } from "node:test";
import assert from "node:assert/strict";
import { devicesStatusTools } from "./devices-status-tool.js";

test("paired_devices_status lists names and days, the blocked ones, and no address or email", async () => {
  const [tool] = devicesStatusTools(() => ({
    devices: [{ name: "OnePlus", createdAt: "2026-12-01T08:00:00Z", lastSeen: "2026-12-20T09:00:00Z", lastAddress: "100.64.0.9", email: "guest@example.com" } as never, { name: "Claude", createdAt: "2026-12-02T08:00:00Z", scope: "connector" }],
    blocked: [{ name: "Old phone", address: "100.64.0.7", at: "2026-12-10T10:00:00Z" }],
    devicesOnly: false,
  }));
  assert.equal(tool!.risk, "read");
  const { output } = await tool!.run({}, {} as never);
  assert.match(output, /2 paired devices/);
  assert.match(output, /OnePlus: paired 2026-12-01, last seen 2026-12-20/);
  assert.match(output, /Claude \(connector only\).*never seen/);
  assert.match(output, /blocked: Old phone \(2026-12-10\)/);
  assert.doesNotMatch(output, /100\.64|example\.com/);
});

test("paired_devices_status before remote access is set up", async () => {
  const { output } = await devicesStatusTools(() => undefined)[0]!.run({}, {} as never);
  assert.match(output, /not ready/);
});
