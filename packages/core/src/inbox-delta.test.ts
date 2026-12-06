import assert from "node:assert/strict";
import { test } from "node:test";
import { InboxDeltas } from "./inbox-delta.js";

const parse = (s: string) => JSON.parse(s) as { tasks: Array<{ id: string; s?: string }>; rev: string; delta?: { since: string; order?: string[] }; counts?: number };

test("InboxDeltas: the first answer is whole and carries rev", () => {
  const d = new InboxDeltas();
  const a = d.answer({ counts: 1 }, [{ id: "a" }, { id: "b" }]);
  const b = parse(a.body);
  assert.equal(a.delta, false);
  assert.deepEqual(b.tasks.map((t) => t.id), ["a", "b"]);
  assert.equal(b.rev, a.rev);
  assert.equal(b.counts, 1);
});

test("InboxDeltas: since a known rev only changed tasks come, order only when it moved", () => {
  const d = new InboxDeltas();
  const r0 = d.answer({}, [{ id: "a", s: "w" }, { id: "b", s: "w" }]).rev;
  const same = d.answer({}, [{ id: "a", s: "w" }, { id: "b", s: "w" }], r0);
  assert.equal(same.rev, r0);
  assert.deepEqual(parse(same.body).tasks, []);
  assert.equal(parse(same.body).delta?.order, undefined);
  const one = parse(d.answer({}, [{ id: "a", s: "w" }, { id: "b", s: "run" }], r0).body);
  assert.deepEqual(one.tasks, [{ id: "b", s: "run" }]);
  assert.deepEqual(one.delta, { since: r0 });
  const moved = parse(d.answer({}, [{ id: "c" }, { id: "a", s: "w" }], r0).body);
  assert.deepEqual(moved.tasks, [{ id: "c" }]);
  assert.deepEqual(moved.delta?.order, ["c", "a"]);
});

test("InboxDeltas: an unknown or forgotten rev gets the whole list; the rest of the state changes the rev", () => {
  const d = new InboxDeltas(2);
  const r0 = d.answer({ q: 1 }, [{ id: "a" }]).rev;
  assert.notEqual(d.answer({ q: 2 }, [{ id: "a" }]).rev, r0);
  d.answer({ q: 3 }, [{ id: "a" }]);
  assert.equal(d.answer({ q: 4 }, [{ id: "a" }], r0).delta, false);
  assert.equal(d.answer({ q: 4 }, [{ id: "a" }], "nope").delta, false);
});
