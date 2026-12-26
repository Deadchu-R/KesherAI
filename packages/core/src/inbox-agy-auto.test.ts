import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agent } from "@agentclientprotocol/sdk";
import { AcpAgent } from "./acp.js";
import { fakeCoder, inboxFor, setup, TASK } from "./inbox-test-kit.js";
import type { TaskInbox } from "./inbox-runner.js";
import { rmRetry } from "./test-util.js";

/**
 * Antigravity starts by itself (owner 26.12) only for a task that is surely neither security-sensitive nor private,
 * one at a time, on an agy/* branch; out of quota it goes to GhostCLI. A task taken out of the queue never starts.
 */

/** A fake `agy acp` that writes one file; `seen` counts the runs and how many were open at once. */
function fakeAgy(seen: { prompts: number; open: number; most: number }, file = "apps/a.ts") {
  let cwd = "";
  return agent()
    .onRequest("initialize", () => ({ protocolVersion: 1, agentInfo: { name: "fake-agy" }, authMethods: [] }))
    .onRequest("session/new", ({ params }) => {
      cwd = params.cwd;
      return { sessionId: "s1" };
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      seen.prompts++;
      seen.most = Math.max(seen.most, ++seen.open);
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), `export const a = ${seen.prompts + 1};\n`);
      await client.notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } });
      seen.open--;
      return { stopReason: "end_turn" };
    });
}

async function rig(tasks: Record<string, string>, settings: Record<string, unknown> = {}, o: { file?: string; coder?: ReturnType<typeof fakeCoder>["coder"] } = {}) {
  const { root, repo } = await setup(tasks);
  const seen = { prompts: 0, open: 0, most: 0 };
  const live: Record<string, unknown> = { dailyCap: 9, ...settings };
  const { inbox } = inboxFor(repo, root, o.coder, live, undefined, {
    startAgent: (_cwd, h) => AcpAgent.connect(fakeAgy(seen, o.file), h),
    agyByItself: true,
    me: { username: "someone", home: join(root, "home", "someone") },
  });
  // The kit reads a copy of the settings at each call, so a test changes `settings` here.
  return { inbox, root, seen, settings: live };
}

/** Waits until nothing runs and the pumps had a turn. */
async function rest(inbox: TaskInbox) {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 50));
    await inbox.idle();
  }
}

test("a clean Antigravity task starts by itself, one at a time, on an agy/ branch, with no Run ask", async () => {
  const ids = ["c-20261226-01", "c-20261226-02"];
  const h = await rig(Object.fromEntries(ids.map((id) => [id, TASK(id, "antigravity")])));
  try {
    await h.inbox.sync();
    await rest(h.inbox);
    for (const id of ids) {
      const t = await h.inbox.task(id);
      assert.equal(t.status, "done", `${id}: ${t.note}`);
      assert.match(t.branch, /^agy\//);
    }
    assert.deepEqual([h.seen.prompts, h.seen.most], [2, 1]);
    assert.equal(h.inbox.openAsks().length, 0);
  } finally {
    await rmRetry(h.root);
  }
});

test("a security-sensitive, high-risk or private task, or one sent from the hub, keeps the Run tap", async () => {
  const task = (id: string, edit: (t: string) => string) => [id, edit(TASK(id, "antigravity"))] as const;
  const tasks = Object.fromEntries([
    task("c-20261226-11", (t) => t.replace("Add a \"Clear all\" button.", "Fix the login screen.")),
    task("c-20261226-12", (t) => t.replace("risk: medium", "risk: high")),
    task("c-20261226-13", (t) => t.replace("Add a \"Clear all\" button.", "Send the file to somebody@mailbox.example.")),
    task("c-20261226-14", (t) => t.replace("allowed_paths: [apps/**]", "allowed_paths: [\"**\"]")),
  ]);
  const h = await rig(tasks);
  try {
    await h.inbox.sync();
    await h.inbox.fromHub({ taskId: "t-9", title: "Tidy the list", spec: "Sort it by name." }, undefined);
    await h.inbox.sync();
    await rest(h.inbox);
    assert.equal(h.seen.prompts, 0);
    const waiting = (await h.inbox.list()).filter((t) => t.runBy === "antigravity");
    assert.ok(waiting.length >= 4 && waiting.every((t) => t.status === "waiting"), JSON.stringify(waiting.map((t) => [t.id, t.status])));
    assert.ok((await h.inbox.task("h-t-9")).runAsk, "it asks as before");
  } finally {
    await rmRetry(h.root);
  }
});

test("a run that started by itself may not change security files", async () => {
  const id = "c-20261226-15";
  const h = await rig({ [id]: TASK(id, "antigravity") }, {}, { file: "apps/auth.ts" });
  try {
    await h.inbox.sync();
    await rest(h.inbox);
    const t = await h.inbox.task(id);
    assert.equal(h.seen.prompts, 1);
    assert.ok(t.checks?.some((c) => c.name === "security files" && !c.ok), JSON.stringify(t.checks));
  } finally {
    await rmRetry(h.root);
  }
});

test("out of quota, a clean task goes to GhostCLI and a sensitive one waits", async () => {
  const [clean, secret] = ["c-20261226-21", "c-20261226-22"];
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/gpt-6.2-codex"] } });
  const h = await rig({ [clean]: TASK(clean, "antigravity"), [secret]: TASK(secret, "antigravity").replace("Add a \"Clear all\" button.", "Change the password screen.") }, { dailyCap: 0, ghostcli: { enabled: true, dailyCap: 20, models: ["ghostcli/gpt-6.2-codex"] } }, { coder });
  try {
    await h.inbox.sync();
    await rest(h.inbox);
    assert.equal((await h.inbox.task(clean)).runBy, "ghostcli");
    assert.equal((await h.inbox.task(secret)).runBy, "antigravity");
    assert.equal(h.seen.prompts, 0);
    assert.ok(runs.every((r) => !/password/i.test(r.prompt)));
  } finally {
    await rmRetry(h.root);
  }
});

test("an Antigravity task taken out of the queue never starts by itself; Run starts it", async () => {
  const id = "c-20261226-31";
  const h = await rig({ [id]: TASK(id, "antigravity") }, { paused: true });
  try {
    await h.inbox.sync();
    await h.inbox.queueRemove(id);
    h.settings.paused = false;
    await h.inbox.sync();
    await rest(h.inbox);
    assert.equal(h.seen.prompts, 0);
    assert.match((await h.inbox.task(id)).note ?? "", /Taken out of the queue/);
    await h.inbox.run(id, { here: true });
    await rest(h.inbox);
    assert.equal(h.seen.prompts, 1);
  } finally {
    await rmRetry(h.root);
  }
});
