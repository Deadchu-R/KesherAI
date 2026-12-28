import assert from "node:assert/strict";
import { test } from "node:test";
import { INBOX_SUMMARY_PATH, InboxDeltaClient, isDeltaPath, mergeInbox, type InboxAnswer } from "./inbox-delta.js";

test("isDeltaPath: only the plain list path", () => {
  assert.ok(!isDeltaPath("/api/task-inbox?fields=summary&status=running"), "a filtered list is always whole");
  assert.ok(isDeltaPath("/api/task-inbox"));
  assert.ok(!isDeltaPath("/api/task-inbox?fields=summary&limit=40&offset=0"), "a page is always whole");
  assert.ok(isDeltaPath(INBOX_SUMMARY_PATH), "the summary list is asked for changes only too");
  assert.ok(isDeltaPath("/api/task-inbox?tz=-120"));
  assert.ok(!isDeltaPath("/api/task-inbox?full=1"));
  assert.ok(!isDeltaPath("/api/task-inbox?since=x"));
  assert.ok(!isDeltaPath("/api/task-inbox/tasks/t1"));
});

test("mergeInbox: changed tasks replace theirs, order kept or taken from the answer", () => {
  const prev: InboxAnswer = { rev: "r0", tasks: [{ id: "a" }, { id: "b" }], q: 1 };
  const kept = mergeInbox(prev, { rev: "r1", q: 2, tasks: [{ id: "b", s: 1 } as never], delta: { since: "r0" } });
  assert.deepEqual(kept, { rev: "r1", q: 2, tasks: [{ id: "a" }, { id: "b", s: 1 }] });
  const moved = mergeInbox(prev, { rev: "r2", tasks: [{ id: "c" }], delta: { since: "r0", order: ["c", "b"] } });
  assert.deepEqual(moved?.tasks, [{ id: "c" }, { id: "b" }]);
  assert.equal(mergeInbox(prev, { rev: "r3", tasks: [], delta: { since: "other" } }), undefined);
  assert.equal(mergeInbox(prev, { rev: "r3", tasks: [], delta: { since: "r0", order: ["zz"] } }), undefined);
});

test("InboxDeltaClient: asks since the last rev, falls back to the whole list", async () => {
  const asked: string[] = [];
  const answers: InboxAnswer[] = [
    { rev: "r0", tasks: [{ id: "a" }] },
    { rev: "r1", tasks: [{ id: "b" }], delta: { since: "r0", order: ["a", "b"] } },
    { rev: "r2", tasks: [], delta: { since: "lost" } },
    { rev: "r2", tasks: [{ id: "a" }] },
  ];
  const c = new InboxDeltaClient();
  const send = async (p: string) => (asked.push(p), answers.shift());
  assert.deepEqual((await c.get<InboxAnswer>("/api/task-inbox", send)).tasks, [{ id: "a" }]);
  assert.deepEqual((await c.get<InboxAnswer>("/api/task-inbox", send)).tasks, [{ id: "a" }, { id: "b" }]);
  assert.deepEqual((await c.get<InboxAnswer>("/api/task-inbox", send)).tasks, [{ id: "a" }]);
  assert.deepEqual(asked, ["/api/task-inbox", "/api/task-inbox?since=r0", "/api/task-inbox?since=r1", "/api/task-inbox"]);
});
