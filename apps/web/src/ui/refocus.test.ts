import { test } from "node:test";
import assert from "node:assert/strict";
import { isTypingField, refocusAfterDialogs, type RefocusWindow } from "./refocus.js";

/** A field that records typing, the way the chat composer or a Settings input would take it while it has focus. */
function field(doc: { activeElement: unknown }, tagName = "TEXTAREA", extra: Record<string, unknown> = {}) {
  const f = {
    tagName,
    value: "",
    ...extra,
    focus() { doc.activeElement = f; },
    type(text: string) { if (doc.activeElement === f) f.value += text; },
  };
  return f;
}

/** A fake window whose system dialogs take the keyboard away, like Electron on Windows. */
function fakeWindow() {
  let pageFocused = true;
  const timers: Array<() => void> = [];
  const down: Array<(e: { target: unknown }) => void> = [];
  const doc = { activeElement: null as unknown, hasFocus: () => pageFocused };
  const lose = () => { pageFocused = false; doc.activeElement = null; };
  const w: RefocusWindow & { timers: typeof timers; click(t: unknown): void; lose(): void } = {
    document: doc,
    confirm: () => { lose(); return true; },
    alert: () => { lose(); },
    prompt: () => { lose(); return "x"; },
    focus: () => { pageFocused = true; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    addEventListener: (_type, fn) => { down.push(fn); },
    timers,
    click: (t) => { for (const fn of down) fn({ target: t }); },
    lose,
  };
  return w;
}

test("typing still reaches the chat composer after confirm(), alert() and prompt()", () => {
  const w = fakeWindow();
  let asked = 0;
  refocusAfterDialogs(w, () => { asked++; });
  const composer = field(w.document);
  composer.focus();
  assert.equal(w.confirm("Delete this chat?"), true);
  composer.type("a");
  w.alert("Saved");
  composer.type("b");
  assert.equal(w.prompt("Name"), "x");
  composer.type("c");
  for (const t of w.timers) t();
  assert.equal(composer.value, "abc");
  assert.equal(asked, 3);
  assert.equal(w.document.hasFocus(), true);
});

test("a click into a Settings field while the page has no keyboard gives it back", () => {
  const w = fakeWindow();
  let asked = 0;
  refocusAfterDialogs(w, () => { asked++; });
  const setting = field(w.document, "INPUT");
  w.lose();
  w.click(setting);
  setting.type("key name");
  assert.equal(setting.value, "key name");
  assert.equal(asked, 1);
  // With the keyboard already there, a click asks nothing.
  w.click(setting);
  assert.equal(asked, 1);
});

test("in a browser or the phone app (no desktop bridge) nothing is wrapped", () => {
  const w = fakeWindow();
  const confirm = w.confirm;
  refocusAfterDialogs(w, null);
  assert.equal(w.confirm, confirm);
});

test("isTypingField: inputs, textareas and contenteditable; not disabled, read-only or plain elements", () => {
  const doc = { activeElement: null };
  assert.equal(isTypingField(field(doc, "INPUT")), true);
  assert.equal(isTypingField(field(doc, "TEXTAREA")), true);
  assert.equal(isTypingField(field(doc, "DIV", { isContentEditable: true })), true);
  assert.equal(isTypingField(field(doc, "INPUT", { disabled: true })), false);
  assert.equal(isTypingField(field(doc, "INPUT", { readOnly: true })), false);
  assert.equal(isTypingField(field(doc, "BUTTON")), false);
  assert.equal(isTypingField(null), false);
});
