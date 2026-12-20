import test from "node:test";
import assert from "node:assert/strict";
import { frontierAllowed, installCommand, inWindow, readSongeSettings, SONGE_DEFAULTS, songePlan } from "./songe.js";

const at = (h: number, m = 0) => new Date(2026, 11, 18, h, m);
const on = { ...SONGE_DEFAULTS, enabled: true };
const idle = { gameRunning: false, busy: false };

test("the night window crosses midnight and ends at 08:00", () => {
  assert.equal(inWindow(at(23), "23:00", "08:00"), true);
  assert.equal(inWindow(at(3), "23:00", "08:00"), true);
  assert.equal(inWindow(at(7, 59), "23:00", "08:00"), true);
  assert.equal(inWindow(at(8), "23:00", "08:00"), false);
  assert.equal(inWindow(at(22, 59), "23:00", "08:00"), false);
  assert.equal(inWindow(at(3), "bad", "08:00"), false);
});

test("Deep Dream only at night, never during a game; the proxy any time; all off at 08:00", () => {
  assert.deepEqual(songePlan(on, idle, at(2)), { proxy: true, deepDream: true, reason: "" });
  assert.equal(songePlan(on, idle, at(14)).deepDream, false);
  assert.equal(songePlan(on, idle, at(14)).proxy, true);
  assert.equal(songePlan(on, { gameRunning: true, busy: false }, at(2)).deepDream, false);
  assert.equal(songePlan(on, { gameRunning: false, busy: true }, at(2)).deepDream, false);
  assert.deepEqual(songePlan(on, idle, at(8, 2)), { proxy: false, deepDream: false, reason: "window ended" });
  assert.equal(songePlan(SONGE_DEFAULTS, idle, at(2)).proxy, false);
});

test("frontier distillation: off by default, Codex only with a budget", () => {
  assert.equal(frontierAllowed(SONGE_DEFAULTS), false);
  assert.equal(frontierAllowed(readSongeSettings({ frontier: "codex", frontierBudget: 0 })), false);
  assert.equal(frontierAllowed(readSongeSettings({ frontier: "codex", frontierBudget: 2 })), true);
  assert.equal(readSongeSettings({ frontier: "claude-code", frontierBudget: 2 }).frontier, "off");
});

test("settings fall back to the defaults; the install is pinned", () => {
  assert.deepEqual(readSongeSettings(undefined), SONGE_DEFAULTS);
  assert.equal(readSongeSettings({ nightTo: "25:00", port: 80 }).nightTo, "08:00");
  assert.equal(readSongeSettings({ port: 80 }).port, SONGE_DEFAULTS.port);
  assert.deepEqual(installCommand("1.2.3"), ["uv", "tool", "install", "songe==1.2.3"]);
  assert.throws(() => installCommand("latest"));
  assert.throws(() => installCommand(""));
});
