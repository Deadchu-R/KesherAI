import { test } from "node:test";
import assert from "node:assert/strict";
import { applyControlEdit, cleanControlEdit, controlEditField } from "./control-edit.js";

test("controlEditField: only the listed tools, and only when the field is a string in the call", () => {
  assert.equal(controlEditField("browser_open", { url: "https://a.example" }), "url");
  assert.equal(controlEditField("computer_type", { text: "hi" }), "text");
  assert.equal(controlEditField("computer_key", { keys: "ctrl+s" }), "keys");
  assert.equal(controlEditField("browser_click", { ref: "e1" }), undefined);
  assert.equal(controlEditField("browser_open", {}), undefined);
  assert.equal(controlEditField("toString", { url: "x" }), undefined, "no prototype names");
});

test("cleanControlEdit: addresses and keys are one line, typed text keeps line breaks, limits hold", () => {
  assert.equal(cleanControlEdit("url", "  https://a.example/x  "), "https://a.example/x");
  assert.equal(cleanControlEdit("url", "javascript:alert(1)"), undefined, "only web addresses");
  assert.equal(cleanControlEdit("url", "https://a.example/\nx"), undefined);
  assert.equal(cleanControlEdit("keys", "ctrl+\u0007s"), undefined);
  assert.equal(cleanControlEdit("text", "line 1\r\nline 2\tend"), "line 1\nline 2\tend");
  assert.equal(cleanControlEdit("text", "bell\u0007"), undefined);
  assert.equal(cleanControlEdit("text", "   "), undefined);
  assert.equal(cleanControlEdit("keys", "a".repeat(101)), undefined);
  assert.equal(cleanControlEdit("text", 5), undefined);
});

test("applyControlEdit: changes only the field, refuses no change, and never logs typed text itself", () => {
  const r = applyControlEdit("computer_type", { text: "old", delayMs: 5 }, "secret words");
  assert.ok(!("error" in r));
  assert.deepEqual(r.input, { text: "secret words", delayMs: 5 });
  assert.equal(r.summary, "text: 12 characters");
  const u = applyControlEdit("browser_open", { url: "https://a.example" }, "https://b.example");
  assert.ok(!("error" in u) && u.summary === "url: https://b.example");
  assert.ok("error" in applyControlEdit("browser_open", { url: "https://a.example" }, "https://a.example"));
  assert.ok("error" in applyControlEdit("browser_click", { ref: "e1" }, "x"));
});
