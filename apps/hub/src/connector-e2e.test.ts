/**
 * Every kesher_* tool from the PC's answer to what Claude receives: scrubbed, fitted and sealed as the PC does
 * (`packConnectorAnswer`), opened and parsed by the hub, shaped by the MCP tool. Each answer carries every field of its
 * types, so a field the hub's parser or a tool's shape drops fails here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateHubKeys, mapConnectorText, openEnvelope, packConnectorAnswer, parseEnvelope, sealMessage, type ConnectorAnswer, type ConnectorApproval, type ConnectorCategoryEta, type ConnectorJob, type ConnectorTaskDetail, type ConnectorTaskRow, type ConnectorUpdate, type HubFrame, type ProviderQuota } from "../../../packages/shared/src/hub.js";
import { Hub, isHubError, type DeviceSockets } from "./hub.js";
import { callTool, MCP_TOOLS } from "./mcp.js";
import { MemoryStore } from "./store.js";

type Answer = Omit<ConnectorAnswer, "queryId" | "at">;
type Result = { content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

/** A hub with one paired PC that lets the connector in and answers each question with `reply`. */
async function setup() {
  let now = 5_000_000;
  let onSend: ((f: HubFrame) => void) | undefined;
  const sockets: DeviceSockets = { send: (_id, f) => (onSend?.(f), true), isOnline: () => true, close: () => undefined, closeAll: () => undefined };
  const hub = new Hub({ store: new MemoryStore(), sockets, config: { allowedEmail: "owner@example.com" }, verifyIdToken: async () => Promise.reject(new Error("unused")), fireClaude: async () => ({ ok: true as const }), now: () => now });
  const keys = await generateHubKeys(true);
  const start = await hub.pairStart("1.2.3.4", { publicKey: keys.publicKey, kind: "pc", name: "Desk" });
  assert.ok(!isHubError(start));
  assert.ok(!isHubError(await hub.pairApprove(start.code, "Desk")));
  const done = await hub.pairPoll("1.2.3.4", start.pollSecret);
  assert.ok(!isHubError(done) && done.status === "paired");
  await hub.onOpen(done.deviceId);
  await hub.onFrame(done.deviceId, JSON.stringify({ t: "hello", version: "0.6.681", busy: false, optIn: { appear: true, connector: true }, agents: [] }));

  let calls = 0;
  /** One tool call: what the PC was asked, and what Claude gets back. */
  return async (name: string, args: Record<string, unknown>, reply: Answer): Promise<{ asked: Array<Record<string, unknown>>; r: Result; data: Record<string, unknown>; text: string }> => {
    const asked: Array<Record<string, unknown>> = [];
    onSend = (f) => {
      if (f.t !== "deliver" || f.env.kind !== "connector_query") return;
      void (async () => {
        assert.ok(parseEnvelope(f.env), "the PC takes the envelope");
        const q = (await openEnvelope(f.env, keys.privateKey, done.hubKey)) as unknown as Record<string, unknown> & { queryId: string };
        asked.push(q);
        const packed = await packConnectorAnswer(mapConnectorText({ queryId: q.queryId, at: 1, ...reply }, (s) => s));
        const env = await sealMessage({ from: done.deviceId, to: "hub", kind: "connector_answer", compress: packed.compress }, packed.body, keys.privateKey, done.hubKey);
        await hub.onFrame(done.deviceId, JSON.stringify({ t: "send", env }));
      })();
    };
    now += 60_000;
    const r = (await callTool(hub, name as Parameters<typeof callTool>[1], args, "https://hub.example", `grant-${++calls}`)) as unknown as Result;
    return { asked, r, data: r.structuredContent ?? {}, text: r.content[0]!.text };
  };
}

const ROW: Required<ConnectorTaskRow> = { taskId: "r-1", title: "Fix the page", state: "running", executor: "antigravity", queuePos: 2, steps: 4, estSteps: 12, estMinutes: 30, etaAt: 1_700_000_000_000, model: "gpt-6", kind: "code", attention: "needs-you", attentionReason: "approval", overlaps: ["r-2"], updatedAt: 1_700_000_000_000 };

const DETAIL: Required<ConnectorTaskDetail> = {
  ...ROW,
  branch: "gem/r-1",
  result: "Done the page.",
  cause: "check failed",
  startedAt: 1000,
  endedAt: 2000,
  tokens: 123_456,
  lineReason: "category 0a goes first",
  stepLog: [{ tool: "edit_file", target: "a.ts", at: 1500, error: true, reason: "path not allowed: a.ts", fail: { side: "task", code: "guard" } }],
  review: { totalFiles: 1, added: 3, removed: 1, files: [{ path: "a.ts", status: "M", added: 3, removed: 1, binary: false }], diff: "a.ts\n-old\n+new", decision: "approve" },
} as Required<ConnectorTaskDetail>;

const QUOTA: ProviderQuota = {
  id: "claude", kind: "claude", group: "tasks", name: "Claude", state: "out",
  bars: [{ label: "5 h", left: 0.5, used: 3, limit: 9, resetAt: 1_700_000_000_000, pace: 0.4, outAt: 1_700_000_100_000 }],
  today: { runs: 3, done: 2, partial: 1, failed: 1, rateLimited: 1 }, tokensToday: 10, cacheReadToday: 20, week: { tokens: 30, cacheRead: 40 },
  sources: [{ kind: "tasks", label: "KesherAI", tokens: 1, cacheRead: 2, share: 0.5 }], total: { runs: 9, since: 1000 }, avgMinutes: 3.5,
  byTask: { tasks: 3, done: 2, failed: 1, stopped: 0, server: 0, limited: 0, successPct: 66, successPctAll: 66 },
  todayByTask: { tasks: 1, done: 1, failed: 0, stopped: 0, server: 0, limited: 0, successPct: 100 },
  health: { ok: true, model: "m", ms: 5, at: 1000 }, until: 1_700_000_000_000, lastRateLimitAt: 1000, model: "opus", readAt: 1000, offWhy: "signed-out" as never,
  movedTo: [{ name: "Codex", tasks: 2 }], batchTokens: 100, batchSavedUsd: 1.5,
};

test("kesher_tasks: every row field, the time by category, the deadline plan and the text reach Claude", async () => {
  const call = await setup();
  const eta: Required<ConnectorCategoryEta> = { category: "0a", open: 3, estMinutes: 90, etaAt: 1_700_000_000_000, tasks: 1, taskMinutes: 30, items: { S: 1, M: 1, L: 0 }, itemMinutes: 60, highMinutes: 120, variance: 400, p90Sum: 110, waiting: 2, coversRough: true };
  const categoryEta = Array.from({ length: 21 }, (_, i) => ({ ...eta, category: `c${i}` }));
  const sentences = Array.from({ length: 20 }, (_, i) => ({ he: `משפט ${i}`, en: `Sentence ${i}` }));
  const deadlinePlan = { at: 1_700_000_000_000, categories: ["0a"], summary: sentences, assumptions: sentences };
  const text = `31 task(s) match; page 1 of 2.\n${"Time left by category. ".repeat(500)}`.trim();
  const got = await call("kesher_tasks", { categories: "0a, other", deadline: "tomorrow 9:00", page: 2 }, { ok: true, tasks: [ROW], categoryEta, deadlinePlan, text });
  assert.deepEqual([got.asked[0]!.categories, got.asked[0]!.deadline, got.asked[0]!.page], [["0a", "other"], "tomorrow 9:00", 2]);
  assert.deepEqual(got.data.tasks, [ROW]);
  assert.deepEqual(got.data.categoryEta, categoryEta);
  assert.deepEqual(got.data.deadlinePlan, deadlinePlan);
  assert.equal(got.data.text, text);
  assert.ok(got.text.endsWith(text));
});

test("kesher_tasks: a full Hebrew page is not dropped on the way", async () => {
  const call = await setup();
  const tasks = Array.from({ length: 30 }, (_, i) => ({ ...ROW, taskId: `r-${i}`, title: "תיקון המסך של המשימות בטלפון ".repeat(4).trim() }));
  const got = await call("kesher_tasks", {}, { ok: true, tasks, text: "30 task(s) match; page 1 of 1." });
  assert.deepEqual(got.data.tasks, tasks);
});

test("kesher_task: every detail field, with steps and the changed files", async () => {
  const call = await setup();
  const got = await call("kesher_task", { taskId: "r-1" }, { ok: true, task: DETAIL });
  assert.equal(got.asked[0]!.taskId, "r-1");
  assert.deepEqual(got.data.task, DETAIL);
  for (const part of ["123456 tok", "category 0a goes first", "path not allowed: a.ts", "Changes: 1 files", "owner answered: approve", "+new"]) assert.ok(got.text.includes(part), part);
});

test("kesher_add_task, kesher_add_design, kesher_add_code: the PC's words and the new task", async () => {
  const call = await setup();
  for (const [name, args] of [["kesher_add_task", { title: "T", goal: "G", urgent: true }], ["kesher_add_design", { screen: "Menu", change: "bigger" }], ["kesher_add_code", { title: "T", goal: "G", paths: ["a.ts"], check: "tests pass", max_files: 2, risk: "low", urgent: true }]] as const) {
    const got = await call(name, args, { ok: true, text: "Added to the task inbox as r-1.", task: DETAIL });
    assert.equal(got.asked[0]!.op, "add", name);
    assert.deepEqual(got.data.task, DETAIL, name);
    assert.equal(got.data.text, "Added to the task inbox as r-1.", name);
    if ("urgent" in args) assert.equal(got.asked[0]!.urgent, true, name);
    if (name === "kesher_add_design") assert.equal(got.asked[0]!.executor, "ghostcli", "a design task goes to GhostCLI by default");
    if (name === "kesher_add_code") assert.deepEqual([got.asked[0]!.paths, got.asked[0]!.check, got.asked[0]!.maxFiles, got.asked[0]!.risk], [["a.ts"], "tests pass", 2, "low"]);
  }
});

test("kesher_batch_items and kesher_batch_plan", async () => {
  const call = await setup();
  const rows: ConnectorTaskRow[] = [{ taskId: "r-1", title: "design:r-1  Menu [0a]", state: "waiting", executor: "design" }];
  const items = await call("kesher_batch_items", { kinds: ["design"] }, { ok: true, tasks: rows });
  assert.deepEqual(items.data.items, rows);
  assert.match(items.text, /design:r-1 {2}Menu/);
  const plan = await call("kesher_batch_plan", { scope: "waiting" }, { ok: true, text: "3 item(s) fit 1 copy." });
  assert.equal(plan.text, "3 item(s) fit 1 copy.");
});

test("the writes that answer in words: research, move, cancel, action, batch of actions, quick large, job action, approve", async () => {
  const call = await setup();
  const words = "Done on the PC.";
  for (const [name, args, op] of [
    ["kesher_add_research", { topic: "quotas", context: "today", deep: true }, "research"],
    ["kesher_research_move", { taskId: "15", deep: true }, "research-move"],
    ["kesher_cancel", { taskId: "r-1", confirm: true }, "cancel"],
    ["kesher_task_action", { taskId: "r-1", action: "model", model: "gpt-6" }, "action"],
    ["kesher_task_batch", { actions: [{ taskId: "r-1", action: "run" }] }, "action"],
    ["kesher_quick_large", { action: "on", hours: 3 }, "quick-large"],
    ["kesher_usage_stop", { weekMax: 100 }, "usage-stop"],
    ["kesher_job", { jobId: "j-1", action: "retry" }, "job-action"],
    ["kesher_approve", { conversationId: "c1", requestId: "q1", decision: "allow", forMinutes: 10 }, "approve"],
  ] as const) {
    const got = await call(name, args, { ok: true, text: words });
    assert.equal(got.asked[0]!.op, op, name);
    assert.ok(got.text.includes(words), name);
    assert.notEqual(got.r.isError, true, name);
    // A refusal is said in the PC's words too.
    assert.ok((await call(name, args, { ok: false, text: "Refused: not now." })).text.includes("Refused: not now."), name);
  }
});

test("kesher_ask: the whole answer with its lines, or why there is none", async () => {
  const call = await setup();
  const ask = { text: `line 1\n${"א".repeat(2900)}`, model: "Qwen", ms: 1200 };
  const got = await call("kesher_ask", { prompt: "hi" }, { ok: true, ask });
  assert.deepEqual(got.data, ask);
  const late = await call("kesher_ask", { prompt: "hi" }, { ok: true, ask: { error: "timeout", ms: 90_000 } });
  assert.deepEqual([late.data, late.r.isError], [{ error: "timeout", ms: 90_000 }, true]);
});

test("kesher_quotas, kesher_agents, kesher_night_report", async () => {
  const call = await setup();
  assert.deepEqual((await call("kesher_quotas", {}, { ok: true, quotas: [QUOTA] })).data.quotas, [QUOTA]);
  const agents = [{ kind: "local-model", state: "busy", label: "Qwen", task: { taskId: "r-1", title: "T", steps: 2, estSteps: 5, now: DETAIL.stepLog[0]! } }];
  assert.deepEqual((await call("kesher_agents", {}, { ok: true, agents })).data.agents, agents);
  const report = `Night report:\n- ran 3\n${"- restored a task\n".repeat(500)}`.trim();
  assert.equal((await call("kesher_night_report", {}, { ok: true, text: report })).text, report);
});

test("kesher_approvals and kesher_jobs: every field, and what was left out of a long list is said", async () => {
  const call = await setup();
  const card: ConnectorApproval = { conversationId: "c1", requestId: "q1", title: "Chat", tool: "run_command", preview: "rm x\nls", reason: "asks", who: "helper", forWhile: true, locked: true, editField: "command", at: "2026-12-23T10:00:00Z" };
  const got = await call("kesher_approvals", {}, { ok: true, approvals: [card], canAnswer: true });
  assert.deepEqual([got.data.approvals, got.data.canAnswer], [[card], true]);
  const noted = await call("kesher_approvals", {}, { ok: true, approvals: [card], canAnswer: true, text: "Too long for one answer, left out: 1 newer approval card(s)." });
  assert.match(noted.text, /left out: 1 newer approval/);
  const job: Required<ConnectorJob> = { jobId: "j-1", kind: "image", state: "failed", title: "a cat", outputs: 2, firstFile: "cat.png", error: "out of memory", canRetry: true };
  assert.deepEqual((await call("kesher_jobs", {}, { ok: true, jobs: [job] })).data.jobs, [job]);
});

test("kesher_updates: check and act carry every fact", async () => {
  const call = await setup();
  const update: Required<ConnectorUpdate> = { installed: "0.6.680", source: "package", latest: "0.6.681", newer: true, building: "0.6.682", buildEstMinutes: 5, buildReadyAt: 1000, notes: ["a fix"], installing: false, step: "download", error: "disk", restartRequired: true, whenFree: true, holding: 1, canForce: true, waits: [{ what: "a chat", why: "running" }], checkError: "slow" };
  assert.deepEqual((await call("kesher_updates", {}, { ok: true, update })).data.update, update);
  const act = await call("kesher_updates", { action: "when_free" }, { ok: true, text: "Install when free is on.", update });
  assert.deepEqual([act.data.update, act.data.text], [update, "Install when free is on."]);
});

test("kesher_tools, kesher_call, kesher_job: a long JSON answer arrives whole", async () => {
  const call = await setup();
  const directory = { areas: [{ id: "media", about: "x", on: true, tools: 40 }], tools: Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, about: "d".repeat(150), schema: { type: "object" } })) };
  const job = { jobId: "xj-1", tool: "make_image", area: "media", state: "done", startedAt: 1, text: 'line "quoted"\n'.repeat(400), assetIds: ["a1"], next: "Done." };
  for (const [name, args, data] of [["kesher_tools", { area: "design" }, directory], ["kesher_call", { tool: "make_image", arguments: {} }, job], ["kesher_job", { jobId: "xj-1" }, job]] as const) {
    const json = JSON.stringify(data);
    assert.ok(json.length > 6000);
    const got = await call(name, args, { ok: true, text: json });
    assert.deepEqual(got.data, { pc: "Desk", ...data }, name);
    assert.equal(got.text, json, name);
  }
});

test("every tool that asks the PC has a case in this file", async () => {
  const { readFile } = await import("node:fs/promises");
  const me = await readFile(new URL(import.meta.url), "utf8");
  const hubOnly = ["list_devices", "get_agent_status", "waiting_for_approval", "list_tasks", "send_task"];
  assert.deepEqual(MCP_TOOLS.map((t) => t.name).filter((n) => !hubOnly.includes(n) && !me.includes(`"${n}"`)), []);
});

test("a 6000-character Hebrew goal fits the envelope on its way to the PC", async () => {
  const call = await setup();
  const goal = "ש".repeat(6000);
  const got = await call("kesher_add_task", { title: "כ".repeat(200), goal }, { ok: true, text: "Added." });
  assert.equal(got.asked[0]!.goal, goal);
});
