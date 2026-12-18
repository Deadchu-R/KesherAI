/** Typing after a system dialog, or after the page lost the keyboard: the lead chat composer and a Settings field. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { installRefocus, isTypingField, type RefocusPage } from "./refocus.js";

/** A fake field: it takes keys only while the page has the keyboard (as in Electron on Windows). */
interface Field { tagName: string; value: string; isContentEditable?: boolean }

/** A fake page whose keyboard focus is lost by a system dialog and given back only by the bridge's refocus. */
function fakePage() {
  let focused = true;
  let onDown: ((e: { target: unknown }) => void) | undefined;
  const page: RefocusPage = {
    confirm: () => { focused = false; return true; },
    alert: () => { focused = false; },
    prompt: () => { focused = false; return "name"; },
    addEventListener: (_type, fn) => { onDown = fn; },
    document: { hasFocus: () => focused },
  };
  const type = (field: Field, text: string) => { if (focused) field.value += text; };
  return {
    page,
    type,
    click: (field: Field) => onDown?.({ target: field }),
    lose: () => { focused = false; },
    refocus: () => { focused = true; },
  };
}

const composer = (): Field => ({ tagName: "TEXTAREA", value: "" });
const settingsField = (): Field => ({ tagName: "INPUT", value: "" });

test("without the fix, typing after confirm() is lost (the bug)", () => {
  const p = fakePage();
  const box = composer();
  p.page.confirm("Delete this chat?");
  p.type(box, "hello");
  assert.equal(box.value, "");
});

test("typing in the chat composer and a Settings field works after confirm, alert and prompt", () => {
  const p = fakePage();
  let calls = 0;
  const soft: unknown[] = [];
  installRefocus(p.page, (s) => { calls++; soft.push(s); p.refocus(); });
  const box = composer();
  const field = settingsField();
  assert.equal(p.page.confirm("Delete this chat?"), true);
  p.type(box, "hello");
  p.page.alert("Saved");
  p.type(field, "my-model");
  assert.equal(p.page.prompt("Name", ""), "name");
  p.type(box, " again");
  assert.equal(box.value, "hello again");
  assert.equal(field.value, "my-model");
  assert.equal(calls, 3);
  assert.deepEqual(soft, [undefined, undefined, undefined], "after a dialog the full refocus (blur, then focus the window)");
});

test("clicking a field while the page has lost the keyboard brings it back; other clicks do nothing", () => {
  const p = fakePage();
  let calls = 0;
  let soft: unknown;
  installRefocus(p.page, (s) => { calls++; soft = s; p.refocus(); });
  const field = settingsField();
  p.click(field);
  assert.equal(calls, 0, "no refocus while the page already has the keyboard");
  p.lose();
  p.click({ tagName: "DIV", value: "" });
  assert.equal(calls, 0, "a click outside a field leaves focus alone");
  p.click(field);
  p.type(field, "abc");
  assert.equal(field.value, "abc");
  assert.equal(calls, 1);
  assert.equal(soft, true, "a click only gives the page the keyboard (no window blur)");
});

test("isTypingField knows inputs, textareas, selects and contenteditable", () => {
  assert.equal(isTypingField({ tagName: "INPUT" }), true);
  assert.equal(isTypingField({ tagName: "textarea" }), true);
  assert.equal(isTypingField({ tagName: "SELECT" }), true);
  assert.equal(isTypingField({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTypingField({ tagName: "SPAN", closest: () => ({}) }), true);
  assert.equal(isTypingField({ tagName: "BUTTON", closest: () => null }), false);
  assert.equal(isTypingField(null), false);
});
