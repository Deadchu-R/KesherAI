/**
 * Typing in the desktop app (Roee, 18.12: "no typing in Settings nor in the lead chat"). A small fake page stands in
 * for the browser: the lead chat's composer (a textarea) and a Settings field (an input). Keys pressed in them must
 * reach them (no app-wide key handler takes them), and a press on them while the page lost the keyboard must ask the
 * desktop app to give it back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

type Listener = (e: FakeEvent) => void;
interface FakeEvent { type: string; target: FakeEl; key?: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; defaultPrevented: boolean; preventDefault(): void }

/** An element that answers `closest` for the selectors the code asks (a field, a tab, a tab list). */
class FakeEl {
  value = "";
  constructor(readonly tag: string, readonly attrs: Record<string, string> = {}) {}
  closest(sel: string): FakeEl | null {
    const field = this.tag === "textarea" || this.tag === "select" || (this.tag === "input" && !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(this.attrs.type ?? "text"));
    if (sel.includes("textarea") && field) return this;
    if (sel === '[role="tab"]' || sel === '[role="tablist"]') return this.attrs.role && sel.includes(this.attrs.role) ? this : null;
    return null;
  }
}

const listeners = new Map<string, Listener[]>();
const on = (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn]);
let pageHasFocus = true;
let refocused = 0;
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.document = { addEventListener: on, hasFocus: () => pageHasFocus, documentElement: { classList: { contains: () => false } } };
g.addEventListener = on;
g.confirm = () => true;
g.alert = () => undefined;
g.kesherDesktop = { refocus: () => void refocused++ };

/** Sends one event through every listener the app registered, as the browser would. */
function fire(type: string, target: FakeEl, extra: Partial<FakeEvent> = {}): FakeEvent {
  const e: FakeEvent = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
  for (const fn of listeners.get(type) ?? []) fn(e);
  return e;
}

/** Types a text into a field: each key goes through the app's key handlers and lands unless one prevented it. */
function type(field: FakeEl, text: string): void {
  for (const key of text) if (!fire("keydown", field, { key }).defaultPrevented) field.value += key;
}

const { refocusAfterDialogs, needsRefocus } = await import("./refocus.js");
const { startTabKeys } = await import("./tabKeys.js");
refocusAfterDialogs();
startTabKeys();

const composer = new FakeEl("textarea", { class: "composer" });
const settingsField = new FakeEl("input", { type: "text" });

test("typing reaches the lead chat composer and a Settings field", () => {
  type(composer, "שלום lead");
  type(settingsField, "https://example.test/v1");
  assert.equal(composer.value, "שלום lead");
  assert.equal(settingsField.value, "https://example.test/v1");
});

test("a press on a field while the page lost the keyboard gives it back (desktop app)", () => {
  pageHasFocus = true;
  refocused = 0;
  fire("pointerdown", composer);
  assert.equal(refocused, 0, "the page has the keyboard: nothing to do");
  pageHasFocus = false;
  fire("pointerdown", composer);
  assert.equal(refocused, 1, "the lead chat composer");
  fire("focusin", composer);
  assert.equal(refocused, 1, "not again within a short while");
});

test("after confirm() the keyboard is given back", () => {
  refocused = 0;
  assert.equal(window.confirm("?"), true);
  assert.equal(refocused, 1);
});

test("only fields that take typing ask for the keyboard", () => {
  assert.equal(needsRefocus(composer, false), true);
  assert.equal(needsRefocus(settingsField, false), true);
  assert.equal(needsRefocus(new FakeEl("input", { type: "checkbox" }), false), false);
  assert.equal(needsRefocus(new FakeEl("div"), false), false);
  assert.equal(needsRefocus(composer, true), false);
  assert.equal(needsRefocus(null, false), false);
});
