import { test } from "node:test";
import assert from "node:assert/strict";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { inboxFor, setup } from "./inbox-test-kit.js";
import { DRIVE_NOTE } from "./inbox-runner.js";

/** While the drive that holds the project is not connected, no waiting task starts; back, it starts by itself. */

test("no task starts while the project's folder cannot be reached", async (t) => {
  const { root, repo } = await setup({});
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  let runs = 0;
  const coder = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash"],
    free: {},
    run: async () => {
      runs++;
      return { text: "Nothing to change." };
    },
  };
  // A heavy load is not in question here: the task is added while the loop is paused, then the drive goes.
  const settings = { paused: true, opencode: { enabled: true } };
  const { inbox } = inboxFor(repo, root, coder, settings);
  await inbox.sync();
  const added = await inbox.add({ title: "Add a clear button", goal: "Add a Clear all button.", executor: "opencode" });
  await inbox.mirrorSettled();
  await rename(join(repo, ".git"), join(repo, ".git-away"));
  settings.paused = false;
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs, 0);
  const waiting = await inbox.task(added.id);
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.note, DRIVE_NOTE);
  await assert.rejects(inbox.run(added.id, { here: true }), /drive is not connected/);
  await rename(join(repo, ".git-away"), join(repo, ".git"));
  await inbox.spaceTick();
  await inbox.pumpOpencode();
  await inbox.idle();
  assert.equal(runs > 0, true, "it starts once the drive is back");
});
