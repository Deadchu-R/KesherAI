import assert from "node:assert/strict";
import { test } from "node:test";
import { canMoveDeep, makeMoveRecord, modeChip, moveDeepBlocked, moveDeepLabel, moveDeepRequest, movedText, moveRecordText, undoMoveRequests } from "./research-deep-toggle";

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

test("deep toggle: a group move is recorded locally and undone one prompt at a time", () => {
  assert.equal(makeMoveRecord([], true, 1), undefined);
  const m = makeMoveRecord([{ id: 3, title: "a" }, { id: 4, title: "b" }], true, 1);
  assert.ok(m);
  assert.deepEqual(m.ids, [3, 4]);
  assert.deepEqual(undoMoveRequests(m).map((r) => [r.path, r.body.deep]), [["/api/gemini-reader/prompts/3/deep", false], ["/api/gemini-reader/prompts/4/deep", false]]);
  assert.equal(moveRecordText(m, false), "2 items · Moved to Deep Research");
  assert.equal(moveRecordText({ ids: [3], title: "a", toDeep: false }, false), "a · Moved to regular research");
});
