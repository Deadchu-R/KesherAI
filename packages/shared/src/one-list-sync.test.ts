import { test } from "node:test";
import assert from "node:assert/strict";
import { markWorkList } from "./one-list-sync.js";
import { parseWorkList, workListLines } from "./work-list.js";

const LIST = [
  "## Backlog",
  "- ⬜ Build the parser of the order line for the board sync, with its check in CI.",
  "- 🟨 A second item that is partly built and still waits for one more code step.\r",
  "- 👤 The owner's own check of the whole flow on the phone, never marked by the tool.",
  "- ✅ Done already, a task that points here changes nothing at all.",
].join("\n");

const ids = workListLines(LIST, { partial: true }).map((i) => i.id);
const task = (id: string, item: number, status = "done", extra: object = {}) => ({ id, status, goal: `WORK_LIST item: ${ids[item]}`, ...extra });
const when = { date: "21.12" };

test("markWorkList: a done task turns its open item 🟨 and names itself; running it again changes nothing", () => {
  const r = markWorkList(LIST, [task("r-1", 0)], when);
  assert.match(r.text.split("\n")[1]!, /^- 🟨 Build the parser.*in CI\. \(🟨 21\.12: done by r-1; not released\)$/u);
  assert.deepEqual(r.marks.map((m) => [m.itemId, m.taskIds, m.to]), [[ids[0], ["r-1"], "🟨"]]);
  assert.equal(markWorkList(r.text, [task("r-1", 0)], when).marks.length, 0);
});

test("markWorkList: ✅ only when every task of the item is done and on main; CRLF and the release are kept", () => {
  const r = markWorkList(LIST, [task("r-2", 1, "done", { merged: "abc1234" })], { date: "21.12", release: "0.6.680" });
  assert.match(r.text.split("\n")[2]!, /^- ✅ A second item.*done by r-2; release 0\.6\.680\)\r$/u);
  const part = markWorkList(LIST, [task("r-2", 1, "done", { merged: "abc" }), task("r-3", 1, "failed")], when);
  assert.equal(part.marks[0]!.to, "🟨");
});

test("markWorkList: owner and done items, unfinished tasks and tasks that name no item are left alone", () => {
  const r = markWorkList(LIST, [task("r-4", 2), task("r-5", 3), task("r-6", 0, "running"), { id: "r-7", status: "done", goal: "Build the parser of the order line" }], when);
  assert.equal(r.text, LIST);
});

test("parseWorkList still leaves 🟨 items out of the devices' list", () => {
  assert.equal(parseWorkList(LIST).length, 3);
});
