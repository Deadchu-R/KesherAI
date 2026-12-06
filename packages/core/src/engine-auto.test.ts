import test from "node:test";
import assert from "node:assert/strict";
import { autoEngineDue } from "./engine-auto.js";

const base = { installed: false, autoInstall: undefined, busy: false, failedBefore: false };

test("a missing engine installs by itself", () => {
  assert.equal(autoEngineDue(base), true);
  assert.equal(autoEngineDue({ ...base, autoInstall: true }), true);
});

test("nothing starts when the engine is there, switched off, busy or failed before", () => {
  assert.equal(autoEngineDue({ ...base, installed: true }), false);
  assert.equal(autoEngineDue({ ...base, autoInstall: false }), false);
  assert.equal(autoEngineDue({ ...base, busy: true }), false);
  assert.equal(autoEngineDue({ ...base, failedBefore: true }), false);
});
