import assert from "node:assert/strict";
import { test } from "node:test";
import { createKesherdSessions } from "./kesherd-sessions.js";

test("two clients keep their own active tab and workspace", () => {
  const s = createKesherdSessions();
  const a = s.open();
  const b = s.open();
  s.update(a, { activeTab: "t1", workspace: "/w/a" });
  s.update(b, { activeTab: "t2" });
  assert.equal(s.get(a)?.activeTab, "t1");
  assert.equal(s.get(a)?.workspace, "/w/a");
  assert.equal(s.get(b)?.activeTab, "t2");
  assert.equal(s.get(b)?.workspace, null);
});

test("unknown sessions are refused and idle ones are swept", () => {
  let t = 0;
  const s = createKesherdSessions(() => t);
  assert.equal(s.update("nope", { activeTab: "x" }), false);
  const a = s.open();
  t = 100;
  const b = s.open();
  assert.equal(s.sweep(50), 1);
  assert.equal(s.get(a), undefined);
  assert.ok(s.get(b));
  assert.equal(s.close(b), true);
  assert.equal(s.size(), 0);
});
