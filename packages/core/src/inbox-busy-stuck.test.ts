import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { TASK, fakeCoder, inboxFor, setup, syncAndRun } from "./inbox-test-kit.js";

/**
 * A run that throws before its own cleanup (work-folder installs, a save) must not leave the task "running" with the
 * executor's stop entry set: the executor then showed as busy and the queue never started the next task.
 */

test("opencode: a start that throws after 'running' fails the task and frees the executor", async () => {
  const { root, repo } = await setup({ "c-20261220-01": TASK("c-20261220-01", "opencode", "size: S\n") });
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder);
  try {
    (inbox as unknown as { installDeps: () => Promise<void> }).installDeps = () => Promise.reject(new Error("install exploded"));
    await syncAndRun(inbox).catch(() => undefined);
    const t = await inbox.task("c-20261220-01");
    assert.equal(t.status, "failed");
    assert.match(t.note ?? "", /install exploded/);
    const priv = inbox as unknown as { opencodeStop?: unknown; geminiCodeStop?: unknown; ghostcliStops: Map<string, unknown> };
    assert.equal(priv.opencodeStop, undefined);
    assert.equal(priv.geminiCodeStop, undefined);
    assert.equal(priv.ghostcliStops.size, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
