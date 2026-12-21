import { test } from "node:test";
import assert from "node:assert/strict";
import { oneListReport, type OneListItem } from "./one-list-report.js";

const item = (id: string, title: string, status: OneListItem["status"] = "todo"): OneListItem => ({ id, category: "0a", status, title });

test("oneListReport: open items with no task are listed; done items and matched ones are not", () => {
  const items = [item("0a/s/a", "Build the parser of the order line"), item("0a/s/b", "Another open item here"), item("0a/s/c", "Finished long ago item", "done")];
  const r = oneListReport(items, [{ id: "t1", title: "0a – x", notes: "anchor 0a/s/a", status: "queued" }]);
  assert.deepEqual(r.itemsWithoutTask.map((i) => i.id), ["0a/s/b"]);
});

test("oneListReport: a task matches by title text too", () => {
  const r = oneListReport([item("0a/s/b", "Another open item here")], [{ id: "t", title: "0a – Another open item here", status: "queued" }]);
  assert.equal(r.itemsWithoutTask.length, 0);
});

test("oneListReport: tasks with no saved category and no number in the title are reported", () => {
  const r = oneListReport([], [{ id: "a", title: "loose", status: "queued" }, { id: "b", title: "0b – x", status: "queued" }, { id: "c", title: "y", category: "7", status: "queued" }, { id: "d", title: "z", category: "nope", status: "queued" }]);
  assert.deepEqual(r.tasksWithoutCategory.map((t) => t.id), ["a", "d"]);
});

test("oneListReport: a running task after a category that still waits is out of order", () => {
  const r = oneListReport([], [
    { id: "w", title: "w", category: "0a", status: "queued" },
    { id: "r1", title: "r1", category: "5", status: "running" },
    { id: "r2", title: "r2", category: "0a", status: "running" },
  ]);
  assert.deepEqual(r.outOfOrder.map((o) => [o.task.id, o.category, o.waitingCategory]), [["r1", "5", "0a"]]);
  assert.equal(oneListReport([], [{ id: "r", category: "5", status: "running" }]).outOfOrder.length, 0);
});

test("oneListReport: tasks no item points to are 'not in WORK_LIST'; an id the list names, closed tasks and a missing list are not", () => {
  const items = [item("0a/s/a", "Build the parser of the order line")];
  const tasks = [
    { id: "r-20261221-2", title: "loose", status: "waiting" },
    { id: "r-20261221-23", title: "named", status: "failed" },
    { id: "r-20261221-30", title: "closed", status: "done" },
    { id: "r-20261221-31", title: "anchored", notes: "0a/s/a", status: "queued" },
  ];
  const list = "- ⬜ DeskDive (re-added as r-20261221-23) stays here.";
  assert.deepEqual(oneListReport(items, tasks, list).tasksNotInWorkList.map((t) => t.id), ["r-20261221-2"]);
  assert.deepEqual(oneListReport([], tasks, list).tasksNotInWorkList, []);
});
