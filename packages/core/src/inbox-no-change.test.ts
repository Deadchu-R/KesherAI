import { test } from "node:test";
import assert from "node:assert/strict";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { TASK, inboxFor, setup } from "./inbox-test-kit.js";

const settings = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, goodHoursOnly: false, takeHeavy: true, dailyCap: 30, models: [] }, failover: { enabled: false } };

/** One GhostCLI run that answers `text` and changes nothing. */
async function runOnce(id: string, text: string) {
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => [],
    free: { ghostcli: { ready: () => true, refused: () => false, models: async () => ["ghostcli/claude-fable-5-2"] } },
    run: async () => ({ text }),
  };
  const { inbox } = inboxFor(repo, root, coder, settings);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    return await inbox.task(id);
  } finally {
    await inbox.idle();
    await inbox.stopAll();
  }
}

test("a run that changed nothing says whether the model answered, and keeps its words on the card", async () => {
  const silent = await runOnce("c-20261218-81", "");
  assert.match(silent.note ?? "", /changed no files \(it answered nothing\)/);
  const said = await runOnce("c-20261218-82", "I will stop here: rate limit 429.");
  assert.match(said.note ?? "", /changed no files \(it answered, without changing anything\)/);
  assert.equal(said.status, "failed", "the model's words are not read as a limit");
  assert.ok(said.watchLog?.some((w) => w.text.includes("I will stop here")));
});
