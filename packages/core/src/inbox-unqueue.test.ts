import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeCoder, inboxFor, setup, syncAndRun, TASK } from "./inbox-test-kit.js";
import { rmRetry } from "./test-util.js";

test("a task taken out of the queue does not start, also for an executor without a line; queueing it again does", async () => {
  const id = "c-20261226-41";
  const { root, repo } = await setup({ [id]: TASK(id, "opencode") });
  const { coder, runs } = fakeCoder();
  const settings: Record<string, unknown> = { paused: true };
  const { inbox } = inboxFor(repo, root, coder, settings);
  try {
    await inbox.sync();
    await inbox.queueRemove(id);
    settings.paused = false;
    await syncAndRun(inbox);
    assert.equal(runs.length, 0);
    assert.equal((await inbox.task(id)).status, "waiting");
    await inbox.queueAdd(id, "pc");
    await inbox.pumpOpencode();
    await inbox.idle();
    assert.equal(runs.length, 1);
  } finally {
    await rmRetry(root);
  }
});
