import assert from "node:assert/strict";
import { test } from "node:test";
import { autoBatchKeys, batchPriority, moveInOrder } from "./gemini-batch-auto.js";
import type { GeminiBatchRow } from "./gemini-batch.js";
import { TASK_CATEGORIES } from "./task-category.js";

const row = (key: string, o: Partial<GeminiBatchRow> = {}): GeminiBatchRow => {
  const [kind, id] = key.split(":") as [GeminiBatchRow["kind"], string];
  return { key, kind, id, title: id, category: "", state: "waiting", chars: 1, ...o };
};
const LIMITS = { maxInFlight: 10, perCopy: 3 };

test("auto pick: waiting only, not held, priority order, at most per copy; claimed and unconfirmed in-flight are skipped", () => {
  const first = TASK_CATEGORIES[0]!;
  const rows = [row("code:c1"), row("research:20"), row("research:3"), row("design:t1", { category: first }), row("design:t2", { state: "sent", claim: "claimed" }), row("design:t3", { state: "sent", claim: "unconfirmed" }), row("design:t4", { held: true }), row("design:t5", { claim: "unconfirmed" })];
  const p = autoBatchKeys(rows, LIMITS);
  assert.deepEqual(p.keys, ["design:t1", "design:t5", "research:3"], "category first, then kind, then id; a stale unconfirmed copy is offered again");
  assert.deepEqual([p.free, p.used], [8, 2]);
  assert.deepEqual(autoBatchKeys(rows, LIMITS, { kinds: ["research"] }).keys, ["research:3", "research:20"]);
  assert.deepEqual(autoBatchKeys(rows, { maxInFlight: 3, perCopy: 3 }).keys, ["design:t1"], "never more than the free slots");
  assert.equal(autoBatchKeys(rows, { maxInFlight: 2, perCopy: 3 }).blocked, "full");
  assert.equal(autoBatchKeys([row("design:t2", { state: "sent" })], LIMITS).blocked, "none");
});

test("owner's order: moved keys go first and the move can pull the next one into the copy", () => {
  const rows = [row("research:1"), row("research:2"), row("research:3"), row("research:4")];
  const shown = batchPriority(rows).map((r) => r.key);
  const order = moveInOrder(shown, "research:3", 1);
  assert.deepEqual(order, ["research:1", "research:2", "research:4", "research:3"]);
  assert.deepEqual(autoBatchKeys(rows, LIMITS, { order }).keys, ["research:1", "research:2", "research:4"]);
  assert.deepEqual(moveInOrder(shown, "research:1", -1), shown, "the first cannot move up");
});
