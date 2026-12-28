import assert from "node:assert/strict";
import { test } from "node:test";
import { LEAD_PAGE, leadBoardPath, readLeadBoard, withServerTotal } from "./lead-load";

const task = (id: string) => ({ id });

test("the path asks by status with a limit", () => {
  const p = leadBoardPath(100);
  assert.match(p, /status=waiting,queued,running,failed,needs-approval/);
  assert.match(p, new RegExp(`limit=${LEAD_PAGE}&offset=100`));
});

test("reads every page up to the server's total", async () => {
  const all = Array.from({ length: 250 }, (_, i) => task(`t${i}`));
  const get = async (path: string) => {
    const offset = Number(/offset=(\d+)/.exec(path)![1]);
    return { tasks: all.slice(offset, offset + LEAD_PAGE), total: all.length, counts: { tasks: 250 } };
  };
  const r = await readLeadBoard<{ id: string }>(get);
  assert.equal(r?.tasks.length, 250);
  assert.equal(r?.counts?.tasks, 250);
});

test("a failed first page gives nothing; a failed later page keeps the first", async () => {
  assert.equal(await readLeadBoard(async () => { throw new Error("x"); }), undefined);
  let n = 0;
  const r = await readLeadBoard<{ id: string }>(async () => {
    if (n++) throw new Error("x");
    return { tasks: [task("a")], total: 5 };
  });
  assert.equal(r?.tasks.length, 1);
  assert.equal(r?.total, 5);
});

test("the panel's waiting count never falls under the server's total", () => {
  const panel = { waiting: [{ count: 2 }, { count: 1 }] };
  assert.equal(withServerTotal(panel, { tasks: [1, 2, 3], total: 10 }).waiting[0]!.count, 9);
  assert.equal(withServerTotal(panel, { tasks: [1, 2, 3], total: 3 }), panel);
});
