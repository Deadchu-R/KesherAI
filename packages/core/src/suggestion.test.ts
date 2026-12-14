import test from "node:test";
import assert from "node:assert/strict";
import { SuggestionGate } from "./suggestion.js";

test("only a changed idle frame triggers once, with a global minute between attempts", () => {
  const gate = new SuggestionGate();
  assert.equal(gate.observe("unity", "a", 2, 0), false);
  assert.equal(gate.observe("code", "a", 2, 1), false);
  assert.equal(gate.observe("unity", "b", 1.5, 1), false);
  assert.equal(gate.observe("unity", "b", 2, 2), true);
  assert.equal(gate.observe("code", "c", 3, 60_001), false);
  assert.equal(gate.observe("code", "c", 4, 60_002), false);
  assert.equal(gate.observe("code", "d", 5, 60_003), true);
});

test("art tools and missing captures never trigger or replace the baseline", () => {
  const gate = new SuggestionGate();
  gate.observe("unity", "a", 2, 0);
  assert.equal(gate.observe("krita", "b", 4, 1), false);
  assert.equal(gate.observe("unity", undefined, 4, 2), false);
  assert.equal(gate.observe("unity", "a", 4, 3), false);
});
