import test from "node:test";
import assert from "node:assert/strict";
import { trayMenu, TRAY_SCRIPT } from "./tray.js";
import type { CompanionStatus } from "./types.js";

const base: CompanionStatus = {
  at: 0,
  companion: { version: "1", pid: 1, startedAt: 0 },
  app: { running: true, apiAnswering: true, version: "0.6.551" },
  disk: { drive: "C:", freeBytes: 120 * 1024 ** 3, lowForUpdate: false },
  watchdog: { used: 0, max: 3, stoppedByUser: false },
  update: { phase: "idle" },
  autostart: false,
};

test("a healthy KesherAI is green with its version", () => {
  const m = trayMenu(base);
  assert.equal(m.state, "ok");
  assert.match(m.tooltip, /0\.6\.551/);
  assert.ok(m.tooltip.length <= 60);
});

test("closed is grey and Stop/Restart are off; hung or low space is amber", () => {
  const closed = trayMenu({ ...base, app: { running: false, apiAnswering: false } });
  assert.equal(closed.state, "off");
  assert.equal(closed.items.find((i) => i.id === "stop")?.disabled, true);
  assert.equal(trayMenu({ ...base, app: { running: true, apiAnswering: false } }).state, "warn");
  assert.equal(trayMenu({ ...base, disk: { ...base.disk, lowForUpdate: true } }).state, "warn");
});

test("the autostart item offers the opposite of what is on", () => {
  assert.ok(trayMenu(base).items.some((i) => i.id === "autostart-on"));
  assert.ok(trayMenu({ ...base, autostart: true }).items.some((i) => i.id === "autostart-off"));
});

test("every menu id is one the main program handles", () => {
  const ids = trayMenu(base).items.map((i) => i.id).filter(Boolean);
  assert.deepEqual(ids, ["open", "restart", "stop", "repair", "update", "status", "autostart-on", "quit"]);
  assert.match(TRAY_SCRIPT, /NotifyIcon/);
});
