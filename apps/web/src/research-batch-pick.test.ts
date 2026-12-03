import assert from "node:assert/strict";
import { test } from "node:test";
import { batchable, cardBatchIds, MAX_BATCH, type BatchPickItem } from "./research-batch-pick.js";

const r = (id: number, status = "not-sent", o: Partial<BatchPickItem> = {}): BatchPickItem => ({ id, kind: "research", status, ...o });

test("card batch: only waiting regular researches go in a batch", () => {
  assert.equal(batchable(r(1)), true);
  assert.equal(batchable(r(1, "sent")), true);
  assert.equal(batchable(r(1, "done")), false);
  assert.equal(batchable(r(1, "not-sent", { deep: true })), false);
  assert.equal(batchable(r(1, "not-sent", { kind: "plan" })), false);
});

test("card batch: this card with the ticked ones, else the next ones then the earlier ones, at most six", () => {
  const list = [r(1), r(2, "done"), r(3), r(4, "not-sent", { deep: true }), r(5)];
  assert.deepEqual(cardBatchIds(list[2]!, list, [5, 1]), [3, 5, 1]);
  // Ticked only itself: as if nothing were ticked.
  assert.deepEqual(cardBatchIds(list[2]!, list, [3]), [3, 5, 1]);
  assert.deepEqual(cardBatchIds(list[0]!, list, []), [1, 3, 5]);
  assert.deepEqual(cardBatchIds(list[4]!, list, []), [5, 1, 3]);
  assert.deepEqual(cardBatchIds(r(9), [r(9)], []), [9]);
  const many = Array.from({ length: 10 }, (_, i) => r(i + 1));
  assert.equal(cardBatchIds(many[0]!, many, []).length, MAX_BATCH);
});
