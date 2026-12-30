import { test } from "node:test";
import assert from "node:assert/strict";
import type { ConnectorAnswer, ConnectorQuery } from "@kesher/shared";
import { connectorTools } from "./mcp-connector-tools.js";

const signal = new AbortController().signal;

/** A desk that records what it was asked and answers with `reply`. */
function fake(reply: (q: ConnectorQuery) => Omit<ConnectorAnswer, "queryId" | "at">) {
  const asked: ConnectorQuery[] = [];
  return { asked, tools: connectorTools(async (q) => (asked.push(q), { queryId: q.queryId, at: 1, ...reply(q) })) };
}
const tool = (tools: ReturnType<typeof connectorTools>, name: string) => tools.find((t) => t.name === name)!;

test("local connector tools: the hub's names, task tools only, read-only ones marked", () => {
  const { tools } = fake(() => ({ ok: true }));
  assert.deepEqual(tools.map((t) => t.name), ["kesher_tasks", "kesher_task", "kesher_add_task", "kesher_add_design", "kesher_batch_items", "kesher_batch_plan", "kesher_add_research", "kesher_research_move", "kesher_cancel", "kesher_add_code", "kesher_task_action", "kesher_task_batch", "kesher_quotas", "kesher_usage_stop", "kesher_agents", "kesher_night_report", "kesher_updates", "kesher_quick_large", "kesher_ask"]);
  assert.ok(!tools.some((t) => /approve|settings|file/.test(t.name)), "no approvals, settings or files from here");
  assert.deepEqual(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name), ["kesher_tasks", "kesher_task", "kesher_batch_items", "kesher_batch_plan", "kesher_quotas", "kesher_agents", "kesher_night_report", "kesher_ask"]);
});

test("local connector tools: a call becomes a checked query for the desk, and the answer becomes the hub's text", async () => {
  const { tools, asked } = fake((q) => (q.op === "tasks" ? { ok: true, tasks: [{ taskId: "r-1", title: "Fix", state: "waiting-run", executor: "antigravity", queuePos: 1 }] } : { ok: true, text: "Started on the PC." }));
  const list = await tool(tools, "kesher_tasks").run({ filter: "open" }, signal);
  assert.equal(list[0]!.text, "r-1 [waiting-run] Fix (antigravity, #1 in line)");
  assert.deepEqual({ op: asked[0]!.op, filter: asked[0]!.filter }, { op: "tasks", filter: "open" });
  assert.ok(asked[0]!.at && /^[\w-]{1,64}$/.test(asked[0]!.queryId), "a fresh id and time");
  assert.equal((await tool(tools, "kesher_task_action").run({ taskId: "r-1", action: "run" }, signal))[0]!.text, "Started on the PC.");
});

test("local connector tools: kind filter, research move and cancel become checked queries; deep is explicit false by default", async () => {
  const { tools, asked } = fake((q) => (q.op === "tasks" ? { ok: true, tasks: [{ taskId: "t-1", title: "Map", state: "waiting", executor: "gemini", kind: "deep-research" }] } : { ok: true, text: "done" }));
  assert.equal((await tool(tools, "kesher_tasks").run({ kind: "deep-research" }, signal))[0]!.text, "t-1 [waiting] Map (deep-research, gemini)");
  assert.equal(asked[0]!.taskKind, "deep-research");
  await tool(tools, "kesher_research_move").run({ taskId: "15", deep: true }, signal);
  assert.deepEqual({ op: asked[1]!.op, taskId: asked[1]!.taskId, deep: asked[1]!.deep }, { op: "research-move", taskId: "15", deep: true });
  await assert.rejects(() => tool(tools, "kesher_research_move").run({ taskId: "15" }, signal), /not allowed/);
  await tool(tools, "kesher_cancel").run({ taskId: "r-1", confirm: true }, signal);
  assert.deepEqual({ op: asked[2]!.op, confirm: asked[2]!.confirm }, { op: "cancel", confirm: true });
  // A long topic is never made deep by the connector: the request carries an explicit false.
  await tool(tools, "kesher_add_research").run({ topic: "x".repeat(190) }, signal);
  assert.equal(asked[3]!.op, "research");
  assert.equal(asked[3]!.deep, undefined, "no deep flag means regular (the PC passes an explicit false)");
  const add = tool(tools, "kesher_add_research").inputSchema as { properties: { deep: { default?: boolean } } };
  assert.equal(add.properties.deep.default, false);
});

test("local connector tools: a request outside the allow-list never reaches the desk; a refusal is an error in words", async () => {
  const { tools, asked } = fake(() => ({ ok: false, text: "This PC does not let the Claude connector in (on the PC: Settings › Kesher Cloud › Claude connector may read and run)." }));
  await assert.rejects(() => tool(tools, "kesher_task_action").run({ taskId: "r-1", action: "approve" }, signal), /not allowed/);
  await assert.rejects(() => tool(tools, "kesher_task").run({ taskId: "../etc" }, signal), /not allowed/);
  assert.equal(asked.length, 0);
  await assert.rejects(() => tool(tools, "kesher_quotas").run({}, signal), /Claude connector may read and run/);
  await assert.rejects(() => connectorTools(undefined).find((t) => t.name === "kesher_agents")!.run({}, signal), /not available yet/);
});

test("kesher_lead_inbox and kesher_lead_reply: the channel to Claude, behind the same switch", async () => {
  const { LeadInbox } = await import("./lead-inbox.js");
  const inbox = new LeadInbox(undefined, () => 5);
  let on = true;
  const tools = connectorTools(undefined, { inbox, allowed: () => on });
  const read = tools.find((t) => t.name === "kesher_lead_inbox")!;
  const reply = tools.find((t) => t.name === "kesher_lead_reply")!;
  assert.match((await read.run({}, signal))[0]!.text, /Nothing is waiting/);
  const m = inbox.send("decision", "<b>Ship</b> it?");
  assert.match((await read.run({ peek: true }, signal))[0]!.text, /decision: Ship it\?/);
  assert.match((await read.run({}, signal))[0]!.text, new RegExp(m.id));
  assert.match((await read.run({}, signal))[0]!.text, /Nothing is waiting/);
  await reply.run({ text: "Yes, ship.", replyTo: m.id }, signal);
  assert.deepEqual(inbox.list().filter((x) => x.from === "claude").map((x) => [x.text, x.replyTo]), [["Yes, ship.", m.id]]);
  await assert.rejects(() => reply.run({ text: "  " }, signal), /Write the answer/);
  on = false;
  await assert.rejects(() => read.run({}, signal), /may read and run is off/);
  await assert.rejects(() => reply.run({ text: "x" }, signal), /may read and run is off/);
  assert.equal(inbox.send("nonsense", "q").kind, "question");
});

test("kesher_lead_send and kesher_lead_read: talk to the lead chat through its own desk, behind the same switch", async () => {
  const { LeadInbox } = await import("./lead-inbox.js");
  const inbox = new LeadInbox(undefined, () => 5);
  const seen: { op: string; text?: string; chatId: string }[] = [];
  const gaps: { asked: string; failed: string }[] = [];
  let on = true;
  const tools = connectorTools(undefined, {
    inbox,
    allowed: () => on,
    leadChat: async (ask) => {
      seen.push({ op: ask.op, text: ask.text, chatId: ask.chatId });
      if (ask.op === "say") return { chatId: ask.chatId, kind: "reply", text: "Proposal ready: add the task." };
      if (ask.op === "status") return { chatId: ask.chatId, kind: "reply", text: "2 running, 1 waiting." };
      return { chatId: ask.chatId, kind: "log", text: "log", log: [{ id: "l1", at: 1000, text: "Added task r-9", undoable: true }] };
    },
    logGap: (g) => gaps.push(g),
  });
  const send = tools.find((t) => t.name === "kesher_lead_send")!;
  const read = tools.find((t) => t.name === "kesher_lead_read")!;
  assert.match((await send.run({ text: "Add a task for the lead chat." }, signal))[0]!.text, /Sent to the lead chat \(connector-/);
  assert.equal(seen[0]!.op, "say");
  assert.equal(seen[0]!.text, "Add a task for the lead chat.");
  await send.run({ text: "Follow up.", conversationId: "thread-1" }, signal);
  assert.equal(seen[1]!.chatId, "thread-1");
  const out = (await read.run({}, signal))[0]!.text;
  assert.match(out, /2 running, 1 waiting/);
  assert.match(out, /\[l1\] .*Added task r-9 \(undoable\)/);
  assert.deepEqual(seen.slice(2).map((s) => s.op), ["status", "log"]);
  await assert.rejects(() => send.run({ text: "  " }, signal), /Write the message/);
  on = false;
  await assert.rejects(() => send.run({ text: "x" }, signal), /may read and run is off/);
  await assert.rejects(() => read.run({}, signal), /may read and run is off/);
  assert.equal(gaps.length, 0);
});

test("kesher_lead_send logs a failure to the gap log and rethrows", async () => {
  const { LeadInbox } = await import("./lead-inbox.js");
  const gaps: { asked: string; failed: string }[] = [];
  const tools = connectorTools(undefined, {
    inbox: new LeadInbox(undefined, () => 5),
    allowed: () => true,
    leadChat: async () => { throw new Error("lead busy"); },
    logGap: (g) => gaps.push(g),
  });
  await assert.rejects(() => tools.find((t) => t.name === "kesher_lead_send")!.run({ text: "Hello lead." }, signal), /lead busy/);
  assert.deepEqual(gaps, [{ asked: "Hello lead.", failed: "lead busy" }]);
});

test("kesher_updates: check reads, when_free and now become update-act; the facts become the hub's words", async () => {
  const update = { installed: "0.6.626", source: "package" as const, latest: "0.6.628", newer: true, notes: ["GhostCLI keeps a cut run's work"], installing: false, whenFree: true, holding: 1, canForce: true, waits: [{ what: "Chat working: Fix the hub", why: "It stops in the middle" }] };
  const { tools, asked } = fake((q) => ({ ok: true, update, ...(q.op === "update-act" ? { text: "Install when free is on." } : {}) }));
  const t = tool(tools, "kesher_updates");
  const text = (await t.run({}, signal))[0]!.text;
  assert.match(text, /A newer version is out: 0\.6\.628 \(installed: 0\.6\.626\)/);
  assert.match(text, /- GhostCLI keeps a cut run's work/);
  assert.match(text, /waits for 1 thing running now:\n- Chat working: Fix the hub/);
  assert.equal(asked[0]!.op, "update");
  assert.match((await t.run({ action: "when_free" }, signal))[0]!.text, /^Install when free is on\./);
  assert.deepEqual({ op: asked[1]!.op, updateAction: asked[1]!.updateAction, confirm: asked[1]!.confirm }, { op: "update-act", updateAction: "when-free", confirm: undefined });
  await t.run({ action: "now", confirm: true }, signal);
  assert.deepEqual({ updateAction: asked[2]!.updateAction, confirm: asked[2]!.confirm }, { updateAction: "now", confirm: true });
  await assert.rejects(() => t.run({ action: "reinstall" }, signal), /check, when_free or now/);
  assert.equal(asked.length, 3);
});

test("kesher_tasks summary and limit, and kesher_task_batch: one line per action, a refused step does not stop the rest", async () => {
  const rows = [
    { taskId: "r-1", title: "A", state: "done", executor: "local" },
    { taskId: "r-2", title: "B", state: "failed", executor: "local" },
    { taskId: "r-3", title: "C", state: "waiting", executor: "gemini", attention: "needs-you" },
  ];
  const { tools, asked } = fake((q) => (q.op === "tasks" ? { ok: true, tasks: rows as never } : q.taskId === "r-2" ? { ok: false, text: "No such task." } : { ok: true, text: "Queued." }));
  const sum = (await tool(tools, "kesher_tasks").run({ summary: true }, signal))[0]!.text;
  assert.match(sum, /^3 tasks: 1 done, 1 failed, 1 waiting\nNeed action \(2\):/);
  assert.ok(!sum.includes("r-1 "), "finished tasks are not listed");
  assert.equal((await tool(tools, "kesher_tasks").run({ limit: 1 }, signal))[0]!.text.split("\n").length, 1);
  assert.equal((await tool(tools, "kesher_tasks").run({ fields: ["id", "state"] }, signal))[0]!.text, "id | state\nr-1 | done\nr-2 | failed\nr-3 | waiting");
  await assert.rejects(() => tool(tools, "kesher_tasks").run({ fields: ["id", "colour"] }, signal), /Unknown field: colour\. Valid fields: id, state, title/);
  await assert.rejects(() => tool(tools, "kesher_task").run({ taskId: "r-1", fields: ["nope"] }, signal), /Unknown field: nope/);
  const out = (await tool(tools, "kesher_task_batch").run({ actions: [{ taskId: "r-1", action: "queue" }, { taskId: "r-2", action: "queue" }, { taskId: "r-3", action: "queue" }] }, signal))[0]!.text;
  assert.equal(out, "2 of 3 done, 1 refused.\nr-1 queue: ok - Queued.\nr-2 queue: refused - No such task.\nr-3 queue: ok - Queued.");
  assert.equal(asked.filter((q) => q.op === "action").length, 3);
  await assert.rejects(() => tool(tools, "kesher_task_batch").run({ actions: [] }, signal), /non-empty/);
  const bad = (await tool(tools, "kesher_task_batch").run({ actions: [{ taskId: "r-1", action: "approve" }] }, signal))[0]!.text;
  assert.match(bad, /refused - not allowed/);
});

test("kesher_tasks since: only rows changed after the point (ISO or ms), with the PC's now to reuse; a bad value is refused", async () => {
  const rows = [
    { taskId: "r-1", title: "Old", state: "done", executor: "local", updatedAt: 1000 },
    { taskId: "r-2", title: "New", state: "running", executor: "local", updatedAt: 5000 },
    { taskId: "r-3", title: "NoStamp", state: "waiting", executor: "gemini" },
  ];
  const { tools } = fake((q) => (q.op === "tasks" ? { ok: true, tasks: rows as never } : { ok: true }));
  const delta = (await tool(tools, "kesher_tasks").run({ since: 2000 }, signal))[0]!.text;
  assert.match(delta, /^Changed since 1970-01-01T00:00:02\.000Z: 1 of 3 tasks\. now=1 /);
  assert.match(delta, /r-2 \[running\] New/);
  assert.ok(!delta.includes("r-1") && !delta.includes("r-3"));
  assert.match((await tool(tools, "kesher_tasks").run({ since: "1970-01-01T00:00:00.500Z", fields: ["id"] }, signal))[0]!.text, /2 of 3 tasks\.[^\n]*\nid\nr-1\nr-2$/);
  assert.match((await tool(tools, "kesher_tasks").run({ since: 9000 }, signal))[0]!.text, /0 of 3 tasks\.[^\n]*\nNothing changed\.$/);
  await assert.rejects(() => tool(tools, "kesher_tasks").run({ since: "yesterday-ish" }, signal), /Bad since/);
});

test("kesher_task since and updatedAt: Nothing changed, or only the newer steps; updatedAt is a valid column on both tools", async () => {
  const task = { taskId: "r-1", title: "Fix", state: "running", executor: "local", updatedAt: 5000, stepLog: [{ tool: "read_file", target: "a.ts", at: 1000 }, { tool: "edit_file", target: "b.ts", at: 4000 }] };
  const { tools } = fake((q) => (q.op === "task" ? { ok: true, task: task as never } : { ok: true, tasks: [task as never] }));
  assert.match((await tool(tools, "kesher_task").run({ taskId: "r-1", since: 5000 }, signal))[0]!.text, /^Nothing changed since 1970-01-01T00:00:05\.000Z\. now=1 /);
  const delta = (await tool(tools, "kesher_task").run({ taskId: "r-1", since: 2000 }, signal))[0]!.text;
  assert.match(delta, /^Changed since 1970-01-01T00:00:02\.000Z: 1 of 2 latest steps are newer\. now=1 /);
  assert.ok(delta.includes("edit_file b.ts") && !delta.includes("read_file"), delta);
  assert.equal((await tool(tools, "kesher_task").run({ taskId: "r-1", fields: ["id", "updatedAt"] }, signal))[0]!.text, "id: r-1\nupdatedAt: 1970-01-01T00:00:05.000Z");
  assert.equal((await tool(tools, "kesher_tasks").run({ fields: ["id", "updatedAt"] }, signal))[0]!.text, "id | updatedAt\nr-1 | 1970-01-01T00:00:05.000Z");
  await assert.rejects(() => tool(tools, "kesher_task").run({ taskId: "r-1", since: "later" }, signal), /Bad since/);
});

test("local connector tools: a design task goes to GhostCLI unless another executor is named", async () => {
  const { tools, asked } = fake(() => ({ ok: true }));
  await tool(tools, "kesher_add_design").run({ screen: "Menu", change: "bigger" }, signal);
  await tool(tools, "kesher_add_design").run({ screen: "Menu", change: "bigger", executor: "antigravity" }, signal);
  assert.deepEqual(asked.map((q) => q.executor), ["ghostcli", "antigravity"]);
});
