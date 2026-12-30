import { test } from "node:test";
import assert from "node:assert/strict";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { TASK, inboxFor, setup } from "./inbox-test-kit.js";

/**
 * GhostCLI answered 401 "Missing Authorization" (18.12: its 307 to another ghostcli.cloud host dropped the key). The
 * runs failed; once the connection is ready again (the key works), today's 401 failures wait again by themselves.
 */

const settings = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, goodHoursOnly: false, takeHeavy: true, dailyCap: 30, models: [] }, failover: { auto: false } };

test("ghostcli: tasks that failed with 401 today wait again once the key works, and not while it is refused", async () => {
  const id = "c-20261218-71";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  let ready = true;
  let refuse = true;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-pro"],
    free: { ghostcli: { ready: () => ready, refused: () => !ready, models: async () => ["ghostcli/claude-fable-5-2"] } },
    run: async () => {
      if (refuse) throw new Error("GhostCLI refused the key (401: invalid key). Check the key and address in Settings > Connections.");
      return { text: "Nothing to change." };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, settings);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    let t = await inbox.task(id);
    assert.equal(t.status, "failed", t.note);

    ready = false;
    assert.equal(await inbox.requeueKeyRefused(), 0, "nothing goes back while the key is refused");
    assert.equal((await inbox.task(id)).status, "failed");

    ready = true;
    refuse = false;
    assert.equal(await inbox.requeueKeyRefused(), 1);
    t = await inbox.task(id);
    assert.notEqual(t.status, "failed");
    assert.equal(await inbox.requeueKeyRefused(), 0, "once");
  } finally {
    await inbox.idle();
    await inbox.stopAll();
  }
});

test("ghostcli: a run sent without a key leaves the task waiting, not failed", async () => {
  const id = "c-20261218-72";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  let runs = 0;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => [],
    free: { ghostcli: { ready: () => true, refused: () => false, models: async () => ["ghostcli/claude-fable-5-2", "ghostcli/claude-opus-5-5"] } },
    run: async () => {
      runs++;
      throw new Error("POST https://ghostcli.cloud/v1/chat/completions → 401 Unauthorized: Missing Authorization: Bearer <key> header");
    },
  };
  const { inbox } = inboxFor(repo, root, coder, settings);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.equal(t.status, "waiting", t.note);
    assert.equal(runs, 1, "no second model and no second try while GhostCLI rests");
  } finally {
    await inbox.idle();
    await inbox.stopAll();
  }
});
