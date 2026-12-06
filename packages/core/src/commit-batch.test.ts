import { test } from "node:test";
import assert from "node:assert/strict";
import { CommitBatcher, batchMessage } from "./commit-batch.js";

/** A batcher with a fake clock and timer, and a commit that records its messages (or fails while `fail` is set). */
function setup(quietMs = 120_000, maxWaitMs = 300_000) {
  const commits: string[] = [];
  const errors: unknown[] = [];
  const st = { t: 0, fail: false, due: undefined as number | undefined, fn: undefined as (() => void) | undefined };
  const b = new CommitBatcher(
    async (message) => {
      if (st.fail) throw new Error("push refused");
      commits.push(message);
    },
    { quietMs, maxWaitMs },
    (e) => errors.push(e),
    () => st.t,
    (fn, ms) => ((st.fn = fn), (st.due = st.t + ms), 1),
    () => ((st.fn = undefined), (st.due = undefined)),
  );
  /** Moves the clock to `t`, firing the timer when it is due. */
  const at = async (t: number) => {
    st.t = t;
    if (st.fn && st.due !== undefined && st.due <= t) {
      const fn = st.fn;
      st.fn = undefined;
      fn();
      await new Promise((r) => setImmediate(r));
    }
  };
  return { b, commits, errors, st, at };
}

test("batchMessage: one message stays as it is, several are listed under one line", () => {
  assert.equal(batchMessage(["inbox: task a"]), "inbox: task a");
  assert.equal(batchMessage(["inbox: task a", "inbox: task a"]), "inbox: task a");
  assert.equal(batchMessage(["inbox: task a", "inbox: result b (done)"]), "inbox: 2 updates\n\n- task a\n- result b (done)");
  const many = batchMessage(Array.from({ length: 25 }, (_, i) => `inbox: n${i}`));
  assert.match(many, /^inbox: 25 updates/);
  assert.match(many, /- and 5 more$/);
});

test("mark settles at once; the commit waits for 2 quiet minutes, each write pushing it back", async () => {
  const s = setup();
  await s.b.mark("inbox: result a (done)");
  await s.at(60_000);
  await s.b.mark("inbox: result b (done)");
  await s.at(170_000);
  assert.equal(s.commits.length, 0, "the second write moved the commit to 180 s");
  await s.at(180_000);
  assert.deepEqual(s.commits, ["inbox: 2 updates\n\n- result a (done)\n- result b (done)"]);
  assert.equal(s.b.waiting, 0);
  assert.equal(s.st.fn, undefined, "no timer is left armed");
});

test("a steady stream of writes is still committed 5 minutes after the first of them", async () => {
  const s = setup();
  for (let t = 0; t < 300_000; t += 60_000) {
    await s.at(t);
    await s.b.mark(`inbox: result r${t / 60_000} (done)`);
  }
  await s.at(299_999);
  assert.equal(s.commits.length, 0);
  await s.at(300_000);
  assert.equal(s.commits.length, 1, "the max wait caps the debounce");
  assert.match(s.commits[0]!, /^inbox: 5 updates/);
});

test("flush commits what waits (app closing), and does nothing when nothing waits", async () => {
  const s = setup();
  await s.b.flush();
  assert.equal(s.commits.length, 0, "nothing changed: no commit");
  await s.b.mark("inbox: task a");
  await s.b.flush();
  assert.deepEqual(s.commits, ["inbox: task a"]);
  assert.equal(s.st.fn, undefined);
});

test("a failed commit keeps its writes for the next batch and reports the error, without a retry loop", async () => {
  const s = setup();
  s.st.fail = true;
  await s.b.mark("inbox: result a (done)");
  await s.at(120_000);
  assert.equal(s.errors.length, 1);
  assert.equal(s.b.waiting, 1, "kept");
  assert.equal(s.st.fn, undefined, "no timer of its own: a lasting failure is not retried in a loop");
  s.st.fail = false;
  await s.b.mark("inbox: result b (done)");
  await s.at(240_000);
  assert.deepEqual(s.commits, ["inbox: 2 updates\n\n- result a (done)\n- result b (done)"]);
});

test("quietMs 0 commits with the write, and a failed commit rejects that write", async () => {
  const s = setup(0);
  await s.b.mark("inbox: task a");
  assert.deepEqual(s.commits, ["inbox: task a"]);
  s.st.fail = true;
  await assert.rejects(s.b.mark("inbox: task b"), /push refused/);
});

test("exclusive runs writes and commits one at a time", async () => {
  const s = setup();
  const order: string[] = [];
  let release!: () => void;
  const first = s.b.exclusive(async () => {
    order.push("write a start");
    await new Promise<void>((r) => (release = r));
    order.push("write a end");
  });
  const second = s.b.exclusive(async () => void order.push("write b"));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ["write a start"]);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["write a start", "write a end", "write b"]);
  await assert.rejects(s.b.exclusive(async () => { throw new Error("disk full"); }), /disk full/);
  assert.equal(await s.b.exclusive(async () => 7), 7, "a failed write does not block the next");
});
