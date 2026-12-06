import { test } from "node:test";
import assert from "node:assert/strict";
import { CommitBatcher, batchMessage, type BatchFile } from "./commit-batch.js";

/** A batcher with a manual timer and a commit that records what it was given. */
function setup(fail = false) {
  const commits: Array<{ files: BatchFile[]; message: string }> = [];
  let fire: (() => void) | undefined;
  const b = new CommitBatcher(
    async (files, message) => {
      commits.push({ files, message });
      if (fail) throw new Error("push refused");
    },
    20_000,
    (fn) => ((fire = fn), 1),
    () => void (fire = undefined),
  );
  return { b, commits, fire: () => fire?.(), armed: () => !!fire };
}

test("batchMessage: one message stays as it is, several are listed under one line", () => {
  assert.equal(batchMessage(["inbox: task a"]), "inbox: task a");
  assert.equal(batchMessage(["inbox: task a", "inbox: task a"]), "inbox: task a");
  assert.equal(batchMessage(["inbox: task a", "inbox: result b (done)"]), "inbox: 2 updates\n\n- task a\n- result b (done)");
  const many = batchMessage(Array.from({ length: 25 }, (_, i) => `inbox: n${i}`));
  assert.match(many, /^inbox: 25 updates/);
  assert.match(many, /- and 5 more$/);
});

test("writes inside the window go out as one commit, and every caller settles with it", async () => {
  const s = setup();
  const a = s.b.add([["tasks/a.md", "A"]], "inbox: task a");
  const b = s.b.add([["results/b.md", "B1"]], "inbox: result b (waiting)");
  const c = s.b.add([["results/b.md", "B2"]], "inbox: result b (done)");
  assert.equal(s.commits.length, 0, "nothing is committed before the window ends");
  s.fire();
  await Promise.all([a, b, c]);
  assert.equal(s.commits.length, 1);
  assert.deepEqual(s.commits[0]!.files, [["tasks/a.md", "A"], ["results/b.md", "B2"]], "the later text of a path wins");
  assert.match(s.commits[0]!.message, /^inbox: 3 updates/);
  assert.equal(s.armed(), false,"the timer is cleared after the flush");
});

test("a failed commit rejects every caller of that batch, and the next write starts a new batch", async () => {
  const s = setup(true);
  const a = s.b.add([["tasks/a.md", "A"]], "inbox: task a");
  const b = s.b.add([["tasks/b.md", "B"]], "inbox: task b");
  const settled = Promise.allSettled([a, b]);
  await s.b.flush();
  assert.deepEqual((await settled).map((r) => r.status), ["rejected", "rejected"]);
  const c = s.b.add([["tasks/c.md", "C"]], "inbox: task c");
  assert.equal(s.armed(), true, "a new window opens");
  void c.catch(() => undefined);
  await s.b.flush();
  assert.equal(s.commits.length, 2);
});

test("flush with nothing waiting does nothing", async () => {
  const s = setup();
  await s.b.flush();
  assert.equal(s.commits.length, 0);
});
