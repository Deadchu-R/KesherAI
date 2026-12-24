import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BatchPoll, BatchProvider, BatchRequest } from "@kesher/providers";
import { inboxFor, setup } from "./inbox-test-kit.js";

const RESEARCH = (id: string) => `---
id: ${id}
title: Compare job queues ${id}
kind: research
executor: opus
risk: low
allowed_paths: [docs/research/${id}.md]
max_files: 1
---

## Goal
Compare three job queue libraries for Node.
`;

function provider(polls: BatchPoll[]): BatchProvider & { sent: BatchRequest[][] } {
  const sent: BatchRequest[][] = [];
  return { provider: "anthropic", sent, submit: async (items) => (sent.push([...items]), "msgbatch_1"), poll: async () => polls.shift() ?? { state: "running" }, cancel: async () => undefined };
}

test("inbox batch: with the setting on, a research task is sent, waits for the batch, survives a restart and gets its answer", async () => {
  const { root, repo } = await setup({ "r-20261220-901": RESEARCH("r-20261220-901") });
  let now = Date.now();
  const p = provider([{ state: "ended", results: [{ id: "r-20261220-901", ok: true, text: "# Report\nBullMQ wins.", inputTokens: 2000, outputTokens: 1000 }] }]);
  const settings: Record<string, unknown> = { batchApi: false };
  const { inbox } = inboxFor(repo, root, undefined, settings, () => now, { batchProvider: (n) => (n === "anthropic" ? p : undefined) });
  await inbox.sync();
  assert.equal(await inbox.batchTick(), false, "off by default");
  assert.equal(p.sent.length, 0);
  settings.batchApi = true;
  await inbox.batchTick();
  assert.equal(p.sent.length, 1);
  const t = (await inbox.list()).find((x) => x.id === "r-20261220-901")!;
  assert.equal(t.status, "waiting-batch");
  const st = await inbox.state(true);
  assert.deepEqual(st.batch, { open: 1, tasks: 1, batchTokens: 0, batchSavedUsd: 0 });
  const file = JSON.parse(readFileSync(join(root, "inbox.json"), "utf8")) as { batch?: { open: Array<{ id: string }> } };
  assert.equal(file.batch?.open[0]?.id, "msgbatch_1", "the open batch is saved for a restart");

  // A restart: a new inbox on the same file collects it.
  now += 6 * 60_000;
  const again = inboxFor(repo, root, undefined, settings, () => now, { batchProvider: (n) => (n === "anthropic" ? p : undefined) }).inbox;
  await again.batchTick();
  const done = await again.task("r-20261220-901");
  assert.equal(done.status, "done");
  assert.match(done.summary ?? "", /BullMQ wins/);
  const after = await again.state(true);
  assert.equal(after.batch?.open, 0);
  assert.equal(after.batch?.batchTokens, 3000);
  assert.ok((after.batch?.batchSavedUsd ?? 0) > 0);
});

test("inbox batch: two writers on one queue send a research task once", async () => {
  const { root, repo } = await setup({ "r-20261220-902": RESEARCH("r-20261220-902") });
  const p = provider([]);
  const make = () => inboxFor(repo, root, undefined, { batchApi: true }, undefined, { batchProvider: (n) => (n === "anthropic" ? p : undefined) }).inbox;
  await make().sync();
  const one = make();
  const two = make();
  await one.task("r-20261220-902");
  await two.task("r-20261220-902");
  await Promise.all([one.batchTick(), two.batchTick()]);
  assert.equal(p.sent.length, 1);
  const file = JSON.parse(readFileSync(join(root, "inbox.json"), "utf8")) as { tasks: Array<{ status: string }>; batch: { open: Array<{ id: string; sending?: boolean }> } };
  assert.equal(file.tasks[0]!.status, "waiting-batch");
  assert.deepEqual(file.batch.open.map((b) => [b.id, b.sending]), [["msgbatch_1", undefined]]);
});
