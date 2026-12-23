import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskInbox, type RunCmd } from "./inbox-runner.js";

const NOT_GIT: RunCmd = async () => ({ code: 1, out: "not in tests" });

test("a held task never starts by itself: no agent, no Run, no reassign; Release makes it waiting", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-held-"));
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks: [], today: { date: "", used: 0 } }));
  let started = 0;
  const inbox = new TaskInbox({
    settings: () => ({ enabled: false, repo: "", branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git: NOT_GIT,
    run: NOT_GIT,
    startAgent: () => {
      started++;
      return Promise.reject(new Error("nothing starts here"));
    },
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => 5_000,
  });
  try {
    const t = await inbox.add({ title: "0a – אוטונומיה: a held item", goal: "Build it.\n\nWORK_LIST item: w-00000000000", category: "0a", size: "S", held: true });
    assert.equal(t.status, "held");
    assert.equal(t.boardId, undefined);
    await assert.rejects(inbox.run(t.id, { here: true }), /release/);
    await assert.rejects(inbox.reassign(t.id, "local"), /release/);
    assert.equal((await inbox.task(t.id)).status, "held");
    assert.equal(started, 0);
    const out = await inbox.release(t.id);
    assert.ok(out.status === "waiting" || out.status === "queued");
    await assert.rejects(inbox.release(t.id), /not held/);
  } finally {
    await inbox.close?.();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a held task that is skipped and then taken back is still held", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-held-"));
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks: [], today: { date: "", used: 0 } }));
  const inbox = new TaskInbox({
    settings: () => ({ enabled: false, repo: "", branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git: NOT_GIT,
    run: NOT_GIT,
    startAgent: () => Promise.reject(new Error("nothing starts here")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => 5_000,
  });
  try {
    const t = await inbox.add({ title: "a held item", goal: "Build it.", held: true });
    await inbox.skip(t.id);
    const back = await inbox.unskip(t.id);
    assert.equal(back.status, "held");
    await assert.rejects(inbox.run(t.id, { here: true }), /release/);
    assert.equal((await inbox.release(t.id)).status === "held", false);
    await inbox.skip(t.id);
    assert.equal((await inbox.unskip(t.id)).status, "waiting");
  } finally {
    await inbox.close?.();
    rmSync(root, { recursive: true, force: true });
  }
});
