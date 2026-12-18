import { test } from "node:test";
import assert from "node:assert/strict";
import { STARTUP_PARTS, startupMode } from "./startup-parts.js";

test("startupMode: the saved choice, its default, and the locked core", () => {
  assert.equal(startupMode(undefined, "comfyui"), "first-use");
  assert.equal(startupMode({ comfyui: "off" }, "comfyui"), "off");
  // A mode the part does not offer falls back to its default.
  assert.equal(startupMode({ telegram: "first-use" }, "telegram"), "boot");
  // The core is always at start-up.
  assert.equal(startupMode({ ui: "off" }, "ui"), "boot");
  assert.equal(startupMode({}, "unknown"), "boot");
});

test("STARTUP_PARTS: every default is offered and the core is locked", () => {
  for (const p of STARTUP_PARTS) assert.ok(p.modes.includes(p.default), p.id);
  for (const id of ["ui", "remote", "connector"]) assert.ok(STARTUP_PARTS.find((p) => p.id === id)?.lockedEn, id);
});
