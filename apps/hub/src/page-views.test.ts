/**
 * Draws every hub page view with what an older PC, an older hub, an older copy of this page (its saved tasks and chat)
 * or a hand-edited Drive file may hold: whole payloads, the fewest fields, `null` fields and unknown values. Nothing
 * may throw (2026-12-07 crash audit, after the task inbox crashed on "reading 'trim'" and "reading 'length'").
 * The page runs in a small fake browser (page-dom.test-kit.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDocument, fakeKv, fakeRoutes, installFakeBrowser, loggedErrors, settle, windowListeners, type FakeElement } from "./page-dom.test-kit.js";

installFakeBrowser("#dash");

const { generateHubKeys } = await import("../../../packages/shared/src/hub-crypto.js");
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const pcKeys = await generateHubKeys(false);
const me = await generateHubKeys(false);

/** Every value a field may come as from somewhere older or broken. */
const ODD = [null, undefined, "", "unknown-value", 0, -1, 1e15, [], {}];

/** A presence row as the hub sends it today. */
function fullDevice(id: string, kind: string, online: boolean): Record<string, unknown> {
  return {
    id, name: `Device ${id}`, kind, publicKey: pcKeys.publicKey, online, lastSeen: iso(NOW - 60_000), busy: !online, version: "0.6.590", fingerprint: "ab:cd",
    optIn: { tasks: true, cloud: true, approvals: true, agents: true },
    agents: [{ id: "antigravity", name: "Antigravity", state: "idle" }, { id: "local", name: "Local", state: "busy" }],
    away: { at: iso(NOW - 5_000), note: { running: 2, kind: "sleep" } },
  };
}

/** A task this page saved, with every optional part, in every status and route. */
function fullTask(i: number, status: string, route: string): Record<string, unknown> {
  return {
    taskId: `t${i}`, envId: `e${i}`, title: `Task ${i}`, spec: "do it\nwell", executor: ["auto", "pc-any", "pc-local", "pc-antigravity", "claude-cloud"][i % 5], ifOffline: i % 2 ? "wait" : "cloud", route, to: "pc1", toName: "Office PC",
    createdAt: NOW - i * 60_000, status, line: "a result line", link: "https://github.com/x/y/pull/1", branch: "agy/x",
    history: [{ t: NOW - 1000, he: "נמסר", en: "Delivered" }],
    inbox: { from: "claude", executor: ["antigravity", "local", "gemini", "claude", "opencode"][i % 5], deviceId: "pc1", runId: `r${i}`, at: NOW, estSteps: 6, steps: 3, now: { he: "קורא", en: "Reading" }, retryAt: NOW + 60_000, model: "gemini-3-pro", boardId: `b${i}`, priority: 2, queuePos: 1, lineAt: 1, askNext: true, models: ["a", "b"], standing: i % 3 === 0, kind: ["code", "research", "design"][i % 3], startedAt: NOW - 30_000, endedAt: NOW, cause: "quota" },
  };
}

const STATUSES = ["outbox", "sent", "waiting", "waiting-run", "deferred", "running", "done", "partial", "failed", "blocked", "cancelled", "brand-new-status"];
const ROUTES = ["pc", "claude-cloud", "hold", "brand-new-route"];

/** Saved tasks: whole ones, tiny ones, null fields everywhere, odd values. */
function storedTasks(): unknown[] {
  const out: unknown[] = [];
  let i = 0;
  for (const s of STATUSES) for (const r of ROUTES) out.push(fullTask(i++, s, r));
  const base = fullTask(900, "running", "pc");
  for (const k of Object.keys(base)) for (const v of ODD) out.push({ ...base, taskId: `odd-${k}-${String(i++)}`, [k]: v });
  const inbox = base.inbox as Record<string, unknown>;
  for (const k of Object.keys(inbox)) for (const v of ODD) out.push({ ...base, taskId: `inbox-${k}-${String(i++)}`, inbox: { ...inbox, [k]: v } });
  out.push({ taskId: "tiny" }, { taskId: "tiny2", status: "running" }, { taskId: "tiny3", inbox: {} }, Object.fromEntries(Object.keys(base).map((k) => [k, null])));
  return out;
}

/** The signed-in owner's state (`/api/state`) with odd devices, connections and log rows. */
function ownerState(): Record<string, unknown> {
  const pc = fullDevice("pc1", "pc", true);
  const odd = Object.keys(pc).flatMap((k) => ODD.map((v, j) => ({ ...pc, id: `pc-${k}-${j}`, [k]: v })));
  return {
    devices: [pc, fullDevice("ph1", "phone", false), fullDevice("cmp", "companion", true), fullDevice("cc", "claude-chat", true), fullDevice("x", "brand-new-kind", true), { id: "bare" }, ...odd],
    paused: false, cloudOff: false, cloudReady: true, queued: 3,
    agents: { kept: 5, writtenToday: 10, freeWrites: 1000 },
    connections: [{ id: "c1", name: "Claude", createdAt: iso(NOW), lastUsedAt: iso(NOW), scopes: ["read"] }, { id: "c2" }, { id: "c3", name: null, createdAt: null, scopes: null }],
    audit: [{ ts: NOW, action: "pair", deviceId: "pc1" }, { ts: NOW, action: "brand-new-action" }, { ts: null, action: null }],
  };
}

/** Saved Task chat messages (this page's own, maybe from an older copy of it). */
function chatMsgs(): unknown[] {
  const actions = [{ op: "add", title: "A" }, { op: "move", taskId: "t1", to: "done" }, { op: "brand-new-op" }, { op: null }, {}];
  return [
    { id: "m1", who: "me", text: "hello", at: NOW, pending: true },
    { id: "m2", who: "pc", text: "ok", at: NOW, proposal: { id: "p1", actions, state: "open", destructive: true } },
    { id: "m3", who: "pc", text: "log", at: NOW, log: [{ id: "l1", text: "did x", at: NOW, undo: true }, {}, { text: null }] },
    { id: "m4", who: "pc", text: "draft", at: NOW, draft: { text: "d", actions, state: "waiting" } },
    { id: "m5", who: "pc", at: NOW, proposal: { id: "p2", actions: null, state: "brand-new-state" } },
    { id: "m6", who: "brand-new-who", text: null, at: null, proposal: { state: "applying" }, log: null, draft: { actions: null } },
    { id: "m7" },
  ];
}

/** Calls the page's `hashchange` listener (it draws the page at once, so a throw reaches the test). */
function go(hash: string): FakeElement {
  (globalThis as { location: { hash: string } }).location.hash = hash;
  for (const fn of windowListeners.get("hashchange") ?? []) fn({});
  const root = fakeDocument.getElementById("app");
  assert.ok(root, "the page has its root");
  return root;
}

const root = fakeDocument.createElement("main");
root.setAttribute("id", "app");
fakeDocument.body.append(root);

test("the whole hub page draws every tab with old, tiny, null and unknown data", async () => {
  fakeKv.set("device", { deviceId: "page-me", token: "tok", hubKey: pcKeys.publicKey, privateKey: me.privateKey, publicKey: me.publicKey, name: "Phone" });
  fakeKv.set("tasks", storedTasks());
  fakeKv.set("taskchat", chatMsgs());
  fakeKv.set("pcKeys", { pc1: { name: "Office PC", publicKey: pcKeys.publicKey, optIn: { approvals: true } }, broken: null });
  fakeRoutes.set("/api/config", () => ({ googleClientId: null, vapidPublicKey: 5 }));
  fakeRoutes.set("/api/state", ownerState);
  await import("../page/app.js");
  await settle(40);
  assert.deepEqual(loggedErrors.map(String), [], "the page started without an error");
  for (const tab of ["#dash", "#agents", "#devices", "#tasks", "#new", "#quotas", "#pair", "#settings", "#waiting", "#nonsense"]) {
    const page = go(tab);
    assert.ok(page.textContent.length > 0, `${tab} drew something`);
  }
  // Open every task row the dashboard and the tasks tab show (the task detail).
  const rows = go("#dash").querySelectorAll(".trow").filter((r) => r.listeners.has("click"));
  assert.ok(rows.length > 0, "the dashboard lists open tasks");
  for (const r of rows) {
    r.fire("click");
    go("#tasks");
  }
  for (const r of go("#tasks").all().filter((e) => e.tagName === "BUTTON" && /פרטים|Details|›/.test(e.textContent)).slice(0, 40)) {
    r.fire("click");
    go("#tasks");
  }
  go("#tasks");
  await settle();
  const tasks = go("#tasks").textContent;
  assert.match(tasks, /Task 1\b/, "the saved tasks are listed");
  assert.match(tasks, /hello/, "the saved Task chat is shown");
  assert.match(go("#devices").textContent, /Device pc1/, "the owner's devices are listed");
  assert.deepEqual(loggedErrors.map(String), []);
});

/** Opens a raw payload with the relay's own reader, as the page gets it from a PC (null when it refuses it). */
const { parseSealedBody } = await import("../../../packages/shared/src/hub-protocol.js");
const open = (body: Record<string, unknown>) => parseSealedBody(body, body.type as never) as Record<string, unknown> | null;

const SOURCES = ["chat-helper", "inbox", "antigravity", "claude-cloud", "claude-chat"];
const RUN_STATES = ["queued", "running", "waiting", "done", "failed", "cancelled"];
const INBOX = ["waiting", "waiting-run", "running", "done", "failed", "partial", "deferred"];
const EXEC = ["antigravity", "local", "gemini", "claude", "opencode", "ghostcli", "brand-new"];
const EVENTS = [
  { type: "started", title: "T", source: "inbox" }, { type: "step" }, { type: "tool", name: "edit_file", ok: false }, { type: "file", path: "a/b.ts", op: "zap" },
  { type: "usage" }, { type: "waiting", requestId: "req-00001", conversationId: "conv-0001" }, { type: "done" }, { type: "failed" }, { type: "cancelled" },
];

test("each hub view draws the fewest and fullest payloads the PC's checked readers let through", async () => {
  const { HubDevice } = await import("../page/device.js");
  const { applyAgentBatch, sortedCards } = await import("../../../packages/shared/src/hub-agents.js");
  const { agentsTab, agentsSummary } = await import("../page/agents.js");
  const { waitingSection, waitingEntries } = await import("../page/waiting.js");
  const { boardGroup } = await import("../page/board.js");
  const { quotasPage } = await import("../page/quotas.js");
  const { claudeWorkSection } = await import("../page/claude-work.js");
  const { nowNextSections, workTabs } = await import("../page/work.js");
  const { taskChatPanel, actionText, onChatAnswer } = await import("../page/task-chat.js");
  const { toWorkTask, runToWorkTask } = await import("../../../packages/shared/src/hub-work.js");
  const { cleanPresenceList } = await import("../page/page-input.js");

  const device = new HubDevice();
  const d = device as unknown as Record<string, (...a: unknown[]) => unknown> & { livePresence: unknown; ident: unknown };
  const pcs = cleanPresenceList(ownerState().devices);
  d.livePresence = pcs;
  d.ident = { deviceId: "page-me", token: "t", hubKey: pcKeys.publicKey, privateKey: me.privateKey, publicKey: me.publicKey, name: "Phone" };
  const ids = pcs.map((p) => p.id);

  // Agent runs: every source x state, the fewest fields and every event kind.
  let n = 0;
  for (const source of SOURCES) for (const state of RUN_STATES) {
    const runId = `run-${String(n++).padStart(5, "0")}`;
    const minimal = open({ type: "agent_event", runId, state: { runId, source, state }, events: [] });
    const full = open({ type: "agent_event", runId, events: EVENTS.map((e, i) => ({ ...e, seq: i + 1, t: NOW })), state: { runId, source, state, title: "A run", model: "m", step: 3, of: 9, label: "edit_file", startedAt: NOW - 9000, lastEventAt: NOW, tokensIn: 12_000, tokensOut: 300, files: 2, fileNames: ["a.ts", "b.ts"], waiting: { reason: "run-press", requestId: "req-00002", conversationId: "conv-0002", summary: "Run?" }, branch: "agy/x", link: "https://github.com/x/y/pull/2", summary: "ok", name: "Named", note: "A note" } });
    assert.ok(minimal && full, `the reader takes a ${source}/${state} run`);
    applyAgentBatch(device.agents, ids[n % 3]!, minimal as never, NOW - n * 1000, n);
    applyAgentBatch(device.agents, ids[n % 3]!, { ...full, runId: `${runId}f`, state: { ...(full.state as object), runId: `${runId}f` } } as never, NOW, n);
  }
  // Approvals, board items, quotas and the agents' work list, each at its fewest fields.
  d.onApprovals("pc1", [open({ type: "approvals", items: [{ requestId: "req-00003", conversationId: "conv-0003" }, { requestId: "req-00004", conversationId: "conv-0004", kind: "run" }, { requestId: "req-00005", conversationId: "conv-0005", kind: "run", next: true, title: "Run in Antigravity? x" }] })!.items].flat(), NOW);
  const board = open({ type: "board", items: ["open", "claimed", "blocked", "done"].map((status, i) => ({ id: `board-${i}000`, status, title: `B${i}` })) })!;
  d.onBoard("pc1", board.items, board.doneTotal, 1, NOW);
  d.onQuotas("pc1", open({ type: "quotas", items: ["antigravity", "local", "claude", "gemini"].map((kind) => ({ id: `q-${kind}`, name: kind, kind })) })!.items, NOW);
  const work = open({ type: "claude_work", sessions: [{ id: "s1", title: "S", commits: [{ sha: "abcdef1", title: "c" }] }], running: [{ title: "R" }, {}] })!;
  d.onClaudeWork("pc1", work.sessions, work.running, NOW);
  // Inbox reports: every state x executor, the fewest fields (and one with every optional part).
  let k = 0;
  for (const state of INBOX) for (const executor of EXEC) {
    const r = open({ type: "inbox_task", taskId: `inbox-${String(k++).padStart(4, "0")}`, title: "Inbox task", state, executor, at: NOW, ...(k % 2 ? { now: { tool: "edit_file" }, agQuota: { left: 0.2 }, retryAt: NOW + 1, models: ["a"], kind: "research", estSteps: 4, steps: 9 } : {}) });
    assert.ok(r, `the reader takes an inbox ${state}/${executor}`);
    await d.onInboxTask(ids[k % 3]!, r);
  }
  assert.ok(device.agents.size >= 60 && device.tasks.length >= 49 && device.waiting().length > 0, "every group was fed");

  const render = () => undefined;
  const agentsView = { device, devices: () => device.presence, open: undefined as string | undefined, setOpen: (key: string | undefined) => void (agentsView.open = key), render, snapshots: () => [] };
  const pairs = device.tasks.map((task) => ({ task, work: toWorkTask(task, false, new Map()) }));
  const workView = { device, render, openAgent: () => undefined, tasks: () => pairs };
  const draw = (what: string, el: { textContent: string } | null) => assert.ok(el === null || typeof el.textContent === "string", what);
  draw("agents tab", agentsTab(agentsView as never) as never);
  draw("agents summary", agentsSummary(agentsView as never) as never);
  for (const c of sortedCards(device.agents.values(), NOW)) {
    agentsView.open = `${c.deviceId}/${c.runId}`;
    draw(`agent card ${c.runId}`, agentsTab(agentsView as never) as never);
  }
  for (const t of device.tasks) {
    agentsView.open = `cloud:${t.taskId}`;
    draw(`cloud card ${t.taskId}`, agentsTab(agentsView as never) as never);
  }
  assert.ok(waitingEntries(device).length > 0);
  draw("waiting", waitingSection({ device, render, openAgent: () => undefined }) as never);
  draw("board", boardGroup({ device, render }, "") as never);
  draw("quotas", quotasPage({ device, devices: () => device.presence }) as never);
  draw("claude work", claudeWorkSection(device) as never);
  for (const s of nowNextSections(workView as never)) draw("now/next", s as never);
  draw("work tabs", workTabs(workView as never, [...pairs.map((p) => p.work), ...sortedCards(device.agents.values(), NOW).map(runToWorkTask)]) as never);
  // The Task chat: answers with the fewest fields, each action kind, and the panel after them.
  for (const a of [{ op: "add", title: "x", executor: "auto" }, { op: "split", taskId: "t1", title: "x", parts: [], executor: "auto" }, { op: "priority", taskId: "t1", title: "x", priority: "high" }, { op: "assign", taskId: "t1", title: "x", to: "local" }, { op: "run", taskId: "t1", title: "x" }, { op: "research", title: "x", topic: "y" }, { op: "companion", title: "x", command: "open" }]) assert.equal(typeof actionText(a as never), "string");
  const { parseTaskChatAnswer } = await import("../../../packages/shared/src/hub-task-chat.js");
  for (const kind of ["reply", "applied", "cancelled", "refused", "undone", "log"]) onChatAnswer(parseTaskChatAnswer({ chatId: `c-${kind}`, kind })!, render);
  draw("task chat", taskChatPanel({ device, render }) as never);
  // A PC that did not carry out an answer says so: the "sent" mark goes and its words show on the entry.
  const asked = device.waiting()[0]!;
  device.approvalActions.set(`${asked.pc.id}/${asked.item.requestId}`, "allow");
  d.onCommandResult(asked.item.requestId, asked.item.conversationId, false, "Not done: too old.");
  assert.equal(device.waiting()[0]!.sent, undefined);
  assert.match(waitingSection({ device, render, openAgent: () => undefined })!.textContent!, /Not done: too old\./);
  assert.deepEqual(loggedErrors.map(String), []);
});
