import assert from "node:assert/strict";
import { test } from "node:test";
import { canMoveDeep, modeChip, moveDeepBlocked, moveDeepLabel, moveDeepRequest, movedText } from "./research-deep-toggle";

test("deep toggle: only waiting research prompts can move", () => {
  assert.equal(canMoveDeep({ kind: "research", status: "not-sent" }), true);
  assert.equal(canMoveDeep({ kind: "research", status: "sent" }), false);
  assert.equal(canMoveDeep({ kind: "research", status: "done", deep: true }), false);
  assert.equal(canMoveDeep({ kind: "plan", status: "not-sent" }), false);
});

test("deep toggle: the label names the target, in both languages", () => {
  assert.equal(moveDeepLabel({ deep: true }, false), "Move to regular research");
  assert.equal(moveDeepLabel({}, false), "Move to deep research");
  assert.equal(moveDeepLabel({ deep: true }, true), "העבר למחקר רגיל");
  assert.equal(moveDeepLabel({ deep: false }, true), "העבר למחקר מעמיק");
});

test("deep toggle: the request flips the mode", () => {
  assert.deepEqual(moveDeepRequest(15, { deep: true }), { path: "/api/gemini-reader/prompts/15/deep", body: { deep: false } });
  assert.deepEqual(moveDeepRequest(16, {}), { path: "/api/gemini-reader/prompts/16/deep", body: { deep: true } });
});

test("deep toggle: a sent or done research says why it cannot move; a waiting one can", () => {
  assert.equal(moveDeepBlocked({ kind: "research", status: "not-sent" }, false), undefined);
  assert.match(moveDeepBlocked({ kind: "research", status: "sent" }, false) ?? "", /Already sent to Gemini/);
  assert.match(moveDeepBlocked({ kind: "research", status: "scheduled" }, true) ?? "", /כבר נשלח/);
  assert.match(moveDeepBlocked({ kind: "research", status: "done" }, false) ?? "", /done/);
  assert.equal(moveDeepBlocked({ kind: "plan", status: "sent" }, false), undefined);
});

test("deep toggle: confirmation and mode chip name the mode in words", () => {
  assert.equal(movedText(true, false), "Moved to Deep Research");
  assert.equal(movedText(false, true), "הועבר למחקר רגיל");
  assert.equal(modeChip(true, false), "🔭 Deep");
  assert.equal(modeChip(undefined, false), "📄 Regular");
});
