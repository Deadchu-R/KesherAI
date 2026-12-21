import { test } from "node:test";
import assert from "node:assert/strict";
import { StepJournal } from "./step-journal.js";

test("a crash mid-action marks the step uncertain and blocks completion until fresh evidence", () => {
  const j = new StepJournal();
  const saved = [j.begin("s1", "click"), j.finish("s1", true, "ok")];
  saved.push(j.begin("s2", "type"));
  // crash here: s2 never finished, and the last line may be torn
  const reloaded = StepJournal.load([...saved, '{"id":"s3"']);
  assert.deepEqual(reloaded.uncertain(), ["s2"]);
  assert.equal(reloaded.canComplete().ok, false);
  assert.equal(reloaded.reconcile("s2", "  "), null);
  assert.ok(reloaded.reconcile("s2", "text field shows hello"));
  assert.equal(reloaded.canComplete().ok, true);
});
