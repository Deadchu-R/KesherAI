import { test } from "node:test";
import assert from "node:assert/strict";
import { workListLines, type InboxTaskView } from "@kesher/shared";
import { workLineReader } from "./one-list-inputs.js";

const LIST = "## Backlog\n- ⬜ Build the parser of the order line for the board sync.";

test("workLineReader: reads only when a task names an item, never waits, and keeps what it read", async () => {
  let reads = 0;
  const lines = workLineReader(async () => (reads++, LIST), 1000, () => 0);
  lines([{ goal: "no item" } as InboxTaskView]);
  assert.equal(reads, 0);
  const t = { goal: `WORK_LIST item: ${workListLines(LIST)[0]!.id}` } as InboxTaskView;
  assert.equal(lines([t])(t), undefined);
  await new Promise((r) => setImmediate(r));
  assert.equal(lines([t])(t), "⬜ Build the parser of the order line for the board sync.");
  assert.equal(reads, 1);
});
