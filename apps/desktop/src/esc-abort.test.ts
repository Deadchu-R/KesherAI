import { test } from "node:test";
import assert from "node:assert/strict";
import { ESC_ACCELERATOR, escHotkeyAction, syncEscHotkey, type ShortcutHost } from "./esc-abort.js";

/** A fake globalShortcut: which keys are held, and the last handler. */
function fakeKeys(taken = false) {
  const held = new Map<string, () => void>();
  const keys: ShortcutHost = {
    isRegistered: (a) => held.has(a),
    register: (a, fn) => {
      if (taken) return false;
      held.set(a, fn);
      return true;
    },
    unregister: (a) => void held.delete(a),
  };
  return { keys, held };
}

test("esc-abort: Esc is held only while computer control acts, and let go for the agent's own Esc", () => {
  assert.equal(escHotkeyAction(false, undefined), "keep", "no status: never held");
  assert.equal(escHotkeyAction(false, { active: false }), "keep", "people who never use computer control: Esc is theirs");
  assert.equal(escHotkeyAction(false, { active: true }), "arm");
  assert.equal(escHotkeyAction(true, { active: true }), "keep");
  assert.equal(escHotkeyAction(true, { active: true, escPass: true }), "disarm");
  assert.equal(escHotkeyAction(true, { active: false }), "disarm");
  assert.equal(escHotkeyAction(true, undefined), "disarm", "the core is gone: let go");
});

test("esc-abort: syncEscHotkey registers Esc with the stop handler and lets it go", () => {
  const { keys, held } = fakeKeys();
  let stops = 0;
  assert.equal(syncEscHotkey(keys, { active: true }, () => stops++), true);
  held.get(ESC_ACCELERATOR)!();
  assert.equal(stops, 1, "Esc presses Stop");
  assert.equal(syncEscHotkey(keys, { active: true, escPass: true }, () => stops++), false);
  assert.equal(held.has(ESC_ACCELERATOR), false);
  assert.equal(syncEscHotkey(keys, { active: false }, () => stops++), false);
});

test("esc-abort: Esc held by another program is reported as not held", () => {
  const { keys } = fakeKeys(true);
  assert.equal(syncEscHotkey(keys, { active: true }, () => undefined), false);
});
