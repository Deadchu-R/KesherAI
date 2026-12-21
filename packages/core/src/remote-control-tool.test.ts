import assert from "node:assert/strict";
import { test } from "node:test";
import { remoteControlText, remoteControlTools } from "./remote-control-tool.js";

const mons = [{ index: 1, label: "2560×1440", primary: true }, { index: 2, label: "1920×1080", primary: false }];

test("remote_control_status names the state and opens the remote-control surface, without touching anything", async () => {
  const [tool] = remoteControlTools({ now: () => 7, settings: () => ({ enabled: true, hasPin: true }), monitors: () => mons });
  assert.equal(tool!.spec.name, "remote_control_status");
  assert.equal(tool!.risk, "read");
  const r = (await tool!.run({}, {} as never)) as { output: string; surface: { kind: string; data: unknown } };
  assert.match(r.output, /is on\./);
  assert.match(r.output, /2 monitors: 1 \(main\) 2560×1440, 2 1920×1080/);
  assert.deepEqual(r.surface, { kind: "remote-control", data: { at: 7, monitors: 2, capture: "jpeg" } });
});

test("remote_control_status: off, no PIN, and a monitor list that fails", async () => {
  const off = (await remoteControlTools({ settings: () => ({ enabled: false, hasPin: false }), monitors: () => mons })[0]!.run({}, {} as never)) as { output: string };
  assert.match(off.output, /is off/);
  const noPin = (await remoteControlTools({ settings: () => ({ enabled: true, hasPin: false }), monitors: () => [] })[0]!.run({}, {} as never)) as { output: string };
  assert.match(noPin.output, /no PIN is set yet/);
  assert.match(noPin.output, /Monitors: unknown/);
  const bad = (await remoteControlTools({ settings: () => ({ enabled: true, hasPin: true }), monitors: () => { throw new Error("x"); } })[0]!.run({}, {} as never)) as { surface: { data: { monitors: number } } };
  assert.equal(bad.surface.data.monitors, 0);
});

test("remoteControlText names the hardware H.264 picture only when native capture is on", () => {
  const m = [{ index: 1, label: "1920x1080", primary: true }];
  assert.doesNotMatch(remoteControlText(true, true, m), /H\.264/);
  assert.match(remoteControlText(true, true, m, "native"), /hardware H\.264/);
  assert.doesNotMatch(remoteControlText(false, true, m, "native"), /H\.264/);
});

test("remoteControlText names the phone's first monitor only when it is not the main one", () => {
  const m = [{ index: 1, label: "1920x1080", primary: true }];
  assert.doesNotMatch(remoteControlText(true, true, m, "jpeg", "primary"), /opens on/);
  assert.match(remoteControlText(true, true, m, "jpeg", "all"), /opens on all monitors/);
  assert.match(remoteControlText(true, true, m, "jpeg", "5"), /monitor id 5/);
});
