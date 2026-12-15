import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { rmRetry } from "./test-util.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyControlEdit, generateHubKeys, importPrivateJwk, openEnvelope, sealMessage, type InboxTaskView, type SealedEnvelope } from "@kesher/shared";
import type { AgentTool } from "@kesher/agent";
import { HubClient, type HubSettings, type HubSocketEvents } from "./hub-client.js";
import { ConnectorDesk, type ConnectorDeps } from "./hub-connector.js";
import { gateControlTools, withControlInfo } from "./control-gate.js";
import { ControlLog, type PolicySettings } from "./control-policy.js";
import { TaskBoard } from "./task-board.js";

const HOME = "/home/someone";

/** Three inbox tasks: one waiting for Run, one running with steps, one done with a result naming a home path. */
function sampleTasks(): InboxTaskView[] {
  const base = { risk: "medium", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 15 };
  return [
    { ...base, id: "r-1", title: "Fix the hub page", goal: "SECRET GOAL TEXT", executor: "antigravity", runBy: "antigravity", from: "claude", status: "waiting" },
    { ...base, id: "r-2", title: "Port the plugin", goal: "g", executor: "local", runBy: "local", from: "roee", status: "running", startedAt: 1000, steps: 4, stepLog: [{ tool: "read_file", target: `${HOME}/kesher/a.ts`, at: 1100 }, { tool: "edit_file", target: "packages/x.ts", at: 1200 }] },
    { ...base, id: "r-3", title: "Research quotas", goal: "g", executor: "gemini", runBy: "gemini", from: "hub", status: "done", startedAt: 900, endedAt: 2000, summary: `Report written; key sk-ant-${"a".repeat(30)} and ${HOME}/notes.md` },
  ] as unknown as InboxTaskView[];
}

function desk(extra: Partial<ConnectorDeps> = {}) {
  const log: string[] = [];
  const did: string[] = [];
  let now = 10_000;
  const deps: ConnectorDeps = {
    inboxTasks: async () => sampleTasks(),
    quotas: async () => [{ id: "antigravity", kind: "antigravity", group: "tasks", name: "Antigravity", state: "ok", bars: [{ label: "Gemini Pro", left: 0.6 }] }],
    agents: () => [{ kind: "local-model", state: "busy", label: "Qwen 3 8B" }],
    inboxCommand: async (action, taskId, from) => (did.push(`${action} ${taskId} ${from.id}`), { ok: true, text: "Started on the PC." }),
    assign: async (taskId, to, confirm) => (did.push(`assign ${taskId} ${to} ${confirm}`), { ok: true, text: `Given to ${to}.` }),
    addTask: async (t) => (did.push(`add ${t.title} ${t.executor}`), { ...sampleTasks()[0]!, id: "r-9", title: t.title }),
    log: (l) => log.push(l),
    ...extra,
  };
  return { d: new ConnectorDesk(deps, () => now, { home: HOME, username: "someone" }), log, did, tick: (ms: number) => (now += ms) };
}

test("connector desk: refused while the opt-in is off, and nothing is read or done", async () => {
  const { d, did, log } = desk({ inboxTasks: async () => assert.fail("read while off") });
  for (const q of [{ queryId: "q1", op: "tasks" as const }, { queryId: "q2", op: "action" as const, taskId: "r-1", action: "run" as const }]) {
    const a = await d.answer(q, false);
    assert.equal(a.ok, false);
    assert.match(a.text!, /Claude connector may read and run/);
  }
  assert.deepEqual(did, []);
  assert.deepEqual(log, ["Claude connector: tasks -> refused", "Claude connector: action:run r-1 -> refused"]);
});

test("connector desk: an allowed call is a life sign of the lead, a refused one and a quick answer are not", async () => {
  let seen = 0;
  const { d } = desk({ leadSeen: () => void seen++, ask: async () => ({ ok: true, text: "ok", model: "m", ms: 1 }) });
  await d.answer({ queryId: "q1", op: "tasks" }, false);
  assert.equal(seen, 0, "the opt-in is off");
  await d.answer({ queryId: "q2", op: "ask", prompt: "move?" }, true);
  assert.equal(seen, 0, "an outside program's question is not the lead");
  await d.answer({ queryId: "q3", op: "tasks" }, true);
  assert.equal(seen, 1);
});

test("connector desk: lists tasks by filter with short fields, never the goal; hub tasks included", async () => {
  const { d } = desk();
  const all = await d.answer({ queryId: "q", op: "tasks", filter: "all" }, true);
  assert.deepEqual(all.tasks!.map((t) => `${t.taskId}:${t.state}`), ["r-1:waiting-run", "r-2:running", "r-3:done"]);
  assert.equal(all.tasks![0]!.queuePos, 1);
  assert.deepEqual(all.tasks!.map((t) => t.attention), ["queued", "working", "done"], "one status per task (agent-board.ts)");
  assert.ok(all.tasks!.every((t) => !t.overlaps), "tasks without allowed paths never collide");
  assert.ok(!JSON.stringify(all).includes("SECRET GOAL"), "no goal text");
  assert.deepEqual((await d.answer({ queryId: "q", op: "tasks", filter: "open" }, true)).tasks!.map((t) => t.taskId), ["r-1"]);
  assert.deepEqual((await d.answer({ queryId: "q", op: "tasks", filter: "ended" }, true)).tasks!.map((t) => t.taskId), ["r-3"]);
  assert.deepEqual((await d.answer({ queryId: "q", op: "tasks", executor: "local" }, true)).tasks!.map((t) => t.taskId), ["r-2"]);
});

test("connector desk: a row says when it needs the person and which active tasks share its files", async () => {
  const mk = (id: string, status: string, allowedPaths: string[]) => ({ ...sampleTasks()[1]!, id, status, allowedPaths }) as unknown as InboxTaskView;
  const { d } = desk({ inboxTasks: async () => [mk("r-1", "needs-approval", ["apps/web/**"]), mk("r-2", "running", ["apps/web/src/a.ts"]), mk("r-3", "running", ["docs/**"])] });
  const rows = (await d.answer({ queryId: "q", op: "tasks", filter: "all" }, true)).tasks!;
  assert.deepEqual(rows.map((t) => [t.taskId, t.attention, t.attentionReason ?? "", (t.overlaps ?? []).join()]), [["r-1", "needs-you", "approval", "r-2"], ["r-2", "working", "", "r-1"], ["r-3", "working", "", ""]]);
});

test("connector desk: one task with steps, scrubbed of the home folder and keys", async () => {
  const { d } = desk();
  const run = await d.answer({ queryId: "q", op: "task", taskId: "r-2" }, true);
  assert.equal(run.task!.steps, 4);
  assert.deepEqual(run.task!.stepLog.map((s) => s.tool), ["read_file", "edit_file"]);
  assert.ok(!JSON.stringify(run).includes(HOME), "home folder hidden");
  const done = await d.answer({ queryId: "q", op: "task", taskId: "r-3" }, true);
  assert.ok(done.task!.result && !done.task!.result.includes("sk-ant-") && !done.task!.result.includes(HOME), done.task!.result);
  assert.equal((await d.answer({ queryId: "q", op: "task", taskId: "nope" }, true)).ok, false);
});

test("connector desk: quotas, agents with the running task's last step, add and the allowed actions only", async () => {
  const { d, did, log } = desk();
  assert.equal((await d.answer({ queryId: "q", op: "quotas" }, true)).quotas![0]!.name, "Antigravity");
  const agents = (await d.answer({ queryId: "q", op: "agents" }, true)).agents!;
  assert.deepEqual(agents[0], { kind: "local-model", state: "busy", label: "Qwen 3 8B", task: { taskId: "r-2", title: "Port the plugin", steps: 4, estSteps: agents[0]!.task!.estSteps, now: { tool: "edit_file", target: "packages/x.ts", at: 1200 } } });
  const added = await d.answer({ queryId: "q", op: "add", title: "New task", goal: "Do it", executor: "auto" }, true);
  assert.match(added.text!, /r-9/);
  await d.answer({ queryId: "q", op: "action", taskId: "r-1", action: "run" }, true);
  await d.answer({ queryId: "q", op: "action", taskId: "r-1", action: "queue" }, true);
  await d.answer({ queryId: "q", op: "action", taskId: "r-2", action: "stop" }, true);
  await d.answer({ queryId: "q", op: "action", taskId: "r-1", action: "assign", to: "local", confirm: true }, true);
  assert.deepEqual(did, ["add New task auto", "inbox-run r-1 connector", "inbox-queue r-1 connector", "inbox-cancel r-2 connector", "assign r-1 local true"]);
  assert.ok(log.every((l) => !l.includes("New task") && !l.includes("Do it")), "the log names no titles or goals");
});

test("connector desk: at most 30 requests a minute", async () => {
  const { d, tick } = desk();
  for (let i = 0; i < 30; i++) assert.equal((await d.answer({ queryId: "q", op: "quotas" }, true)).ok, true);
  assert.match((await d.answer({ queryId: "q", op: "quotas" }, true)).text!, /Too many/);
  tick(60_001);
  assert.equal((await d.answer({ queryId: "q", op: "quotas" }, true)).ok, true);
});

test("hub client: a connector query opens only from the hub, is refused while the opt-in is off, and the answer goes sealed to the hub", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-hubconn-"));
  const s: HubSettings = { enabled: true, url: "https://hub.example.test", reported: [], optIn: { appear: true, acceptTasks: false, acceptLocal: false, acceptAntigravity: false, reportLinks: false } } as HubSettings;
  const sent: Array<Record<string, unknown>> = [];
  let polls = 0;
  const fakeFetch = (async (url: string) => {
    const path = new URL(url).pathname;
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (path === "/api/pair/start") return reply({ code: "ABCD-EFGH", pollSecret: "poll", expiresIn: 300 });
    if (path === "/api/pair/poll") return reply(++polls < 2 ? { status: "pending" } : { status: "paired", deviceId: "dpc", token: "kh_secret_token", hubKey: "" });
    return reply({ ticket: "tick1", rotateDue: false });
  }) as unknown as typeof fetch;
  const ran: string[] = [];
  const client = new HubClient({
    settings: () => s,
    persist: async () => undefined,
    board: new TaskBoard(join(dir, "board.json")),
    version: "test",
    fetch: fakeFetch,
    inboxTasks: async () => sampleTasks(),
    inboxCommand: async (a, id) => (ran.push(`${a} ${id}`), { ok: true, text: "Started on the PC." }),
    openSocket: (_url, on: HubSocketEvents) => {
      queueMicrotask(() => on.open());
      return { send: (x) => sent.push(JSON.parse(x) as Record<string, unknown>), close: () => undefined };
    },
  });
  t.after(async () => {
    client.stop();
    await rmRetry(dir);
  });
  await client.pair();
  for (let i = 0; i < 100 && !client.status().connected; i++) await new Promise((r) => setTimeout(r, 50));
  const hub = await generateHubKeys(false);
  const phone = await generateHubKeys(false);
  const pcPub = (await importPrivateJwk(s.key!)).publicKey;
  await client.onMessage(JSON.stringify({ t: "welcome", deviceId: "dpc", hubKey: hub.publicKey, paused: false, rotateDue: false, presence: [{ id: "dphone", name: "Phone", kind: "phone", publicKey: phone.publicKey, online: true, busy: false, agents: [], optIn: {} }] }));
  const ask = async (from: "hub" | "dphone", body: Record<string, unknown>) => {
    const env = await sealMessage({ from, to: "dpc", kind: "connector_query" }, { type: "connector_query", at: Date.now(), ...body } as never, from === "hub" ? hub.privateKey : phone.privateKey, pcPub);
    await client.onMessage(JSON.stringify({ t: "deliver", env }));
  };
  const answers = async () => Promise.all(sent.filter((f) => f.t === "send" && (f.env as SealedEnvelope).kind === "connector_answer").map((f) => openEnvelope(f.env as SealedEnvelope, hub.privateKey, pcPub)));
  await ask("hub", { queryId: "q1", op: "action", taskId: "r-1", action: "run" });
  let got = await answers();
  assert.equal(got.length, 1);
  assert.ok(got[0]!.type === "connector_answer" && !got[0]!.ok && /Settings › Kesher Cloud/.test(got[0]!.text ?? ""), "opt-in off: refused");
  assert.deepEqual(ran, []);
  await client.setOptIn({ connector: true });
  // A phone cannot use the connector's line (only the hub's key opens it as "hub").
  await ask("dphone", { queryId: "q2", op: "action", taskId: "r-1", action: "run" });
  assert.equal((await answers()).length, 1);
  await ask("hub", { queryId: "q3", op: "action", taskId: "r-1", action: "run" });
  got = await answers();
  assert.equal(got.length, 2);
  assert.ok(got[1]!.type === "connector_answer" && got[1]!.ok && got[1]!.queryId === "q3");
  assert.deepEqual(ran, ["inbox-run r-1"]);
  // A disallowed op (an approval answer, a setting) does not even open: dropped, nothing sent.
  await ask("hub", { queryId: "q4", op: "approve", taskId: "r-1" });
  assert.equal((await answers()).length, 2);
  const env = sent.find((f) => f.t === "send" && (f.env as SealedEnvelope).kind === "connector_answer")!.env as SealedEnvelope;
  assert.equal(env.to, "hub");
  // Replay after a restart: a query from an hour ago (or without its time) is refused and nothing runs.
  await ask("hub", { queryId: "q5", op: "action", taskId: "r-1", action: "run", at: Date.now() - 3_600_000 });
  await ask("hub", { queryId: "q6", op: "action", taskId: "r-1", action: "run", at: undefined });
  got = await answers();
  assert.equal(got.length, 4);
  assert.ok(got[2]!.type === "connector_answer" && !got[2]!.ok && /too old/.test(got[2]!.text ?? ""));
  assert.ok(got[3]!.type === "connector_answer" && !got[3]!.ok && /no time/.test(got[3]!.text ?? ""));
  assert.deepEqual(ran, ["inbox-run r-1"]);
});

/** Chat cards waiting on the PC: a plain command, a dangerous one, screen control, and two that are not chat cards. */
function waitingCards() {
  const base = { title: "Fix the build", preview: `pnpm test in ${HOME}/kesher`, at: "2026-11-27T10:00:00.000Z" };
  return [
    { ...base, conversationId: "c-1", requestId: "q-1", tool: "run_command", reason: "Runs a command.", forWhile: true },
    { ...base, conversationId: "c-1", requestId: "q-2", tool: "run_command", reason: "This command deletes files, so it always needs your approval.", forWhile: false },
    { ...base, conversationId: "c-2", requestId: "q-3", tool: "computer_use_app", reason: "Wants to see your screen.", forWhile: true },
    { ...base, conversationId: "task-inbox", requestId: "q-4", tool: "antigravity", reason: "Run it?", kind: "run" as const },
    { ...base, conversationId: "helper-asks", requestId: "q-5", tool: "x", reason: "y" },
    // A browser step on a bank's site (asked every time): the server marks it userOnly.
    { ...base, conversationId: "c-3", requestId: "q-6", tool: "browser_click", reason: "bank.example is a bank, so every action there is asked.", forWhile: true, userOnly: true },
  ];
}

function approvalsDesk(allow: boolean) {
  const answered: string[] = [];
  const h = desk({
    approvals: { pending: waitingCards, answer: async (c, r, d, from, m) => (answered.push(`${c}/${r} ${d} ${from.kind} ${m ?? "-"}`), true) },
    allowApprovals: () => allow,
  });
  return { ...h, answered };
}

test("connector desk: lists chat approval cards only (not Antigravity asks), scrubbed, with locked ones marked", async () => {
  const { d } = approvalsDesk(false);
  const a = await d.answer({ queryId: "q", op: "approvals" }, true);
  assert.equal(a.ok, true);
  assert.deepEqual(a.approvals!.map((x) => x.requestId), ["q-1", "q-2", "q-3", "q-6"]);
  assert.deepEqual(a.approvals!.map((x) => !!x.locked), [false, true, true, true]);
  assert.equal(a.canAnswer, false);
  assert.ok(!JSON.stringify(a).includes(HOME), "home folder hidden");
  assert.equal((await d.answer({ queryId: "q", op: "approvals" }, false)).ok, false, "the opt-in gates it");
});

test("connector desk: approve answers only when the user allows connected apps, and never a dangerous command or screen control", async () => {
  const off = approvalsDesk(false);
  const refused = await off.d.answer({ queryId: "q", op: "approve", conversationId: "c-1", requestId: "q-1", decision: "allow" }, true);
  assert.equal(refused.ok, false);
  assert.match(refused.text!, /not let connected apps answer/);
  assert.deepEqual(off.answered, []);
  // Deny is always possible: it only stops something.
  assert.equal((await off.d.answer({ queryId: "q", op: "approve", conversationId: "c-1", requestId: "q-2", decision: "deny" }, true)).ok, true);
  assert.deepEqual(off.answered, ["c-1/q-2 deny connector -"]);
  const on = approvalsDesk(true);
  for (const id of [["c-1", "q-2"], ["c-2", "q-3"], ["c-3", "q-6"]] as const) {
    const r = await on.d.answer({ queryId: "q", op: "approve", conversationId: id[0], requestId: id[1], decision: "allow" }, true);
    assert.equal(r.ok, false, id.join("/"));
    assert.match(r.text!, /own approval in KesherAI/);
  }
  assert.deepEqual(on.answered, []);
  const once = await on.d.answer({ queryId: "q", op: "approve", conversationId: "c-1", requestId: "q-1", decision: "allow" }, true);
  assert.deepEqual([once.ok, once.text], [true, "Allowed once."]);
  const ten = await on.d.answer({ queryId: "q", op: "approve", conversationId: "c-1", requestId: "q-1", decision: "allow", forMinutes: 10 }, true);
  assert.match(ten.text!, /10 minutes/);
  assert.deepEqual(on.answered, ["c-1/q-1 allow connector -", "c-1/q-1 allow connector 10"]);
  // A card that is gone, or one that is not a chat's, is "no longer waiting".
  for (const [c, r] of [["c-9", "q-1"], ["task-inbox", "q-4"]]) assert.match((await on.d.answer({ queryId: "q", op: "approve", conversationId: c!, requestId: r!, decision: "allow" }, true)).text!, /no longer waiting/);
  assert.equal((await on.d.answer({ queryId: "q", op: "approve", conversationId: "c-1", requestId: "q-1", decision: "allow" }, false)).ok, false, "the opt-in gates it");
  assert.ok(on.log.every((l) => !/q-1|Fix the build/.test(l.replace(/approve:\w+/, ""))), "the log has no card text");
});

/**
 * A chat card for browser_open on shop.example, answered through the real control gate's recheck (control-gate.ts)
 * and applyControlEdit, as the server's `approvals.edit` does through the session's `approveEdited`.
 */
async function editDesk(allow: boolean) {
  const open: AgentTool = withControlInfo(
    { spec: { name: "browser_open", description: "", inputSchema: { type: "object" } }, risk: "exec", run: async () => ({ output: "ok" }) },
    async (input) => ({ site: new URL(String(input.url)).hostname, url: String(input.url) }),
  );
  const policy: PolicySettings = { mode: "manual", helperMode: "manual", skipAllowed: false, js: "ask", sensitive: ["bank.example"], blocked: ["bad.example"], helperAlways: false };
  const controlLog = new ControlLog();
  const [g] = gateControlTools([open], { chatId: "c-4", settings: () => policy, reviewer: () => undefined, log: controlLog, sites: new Set<string>() });
  const asked = { url: "https://shop.example/a" };
  const gate = await g!.gate!(asked, { signal: new AbortController().signal, recordChange: () => undefined }, { always: false, asked: ["hello"], plan: false, sessionId: "c-4" });
  const ran: string[] = [];
  const answered: string[] = [];
  const card = { title: "Open a page", preview: asked.url, at: "2026-12-15T10:00:00.000Z", conversationId: "c-4", requestId: "q-7", tool: "browser_open", reason: "Opens a page.", forWhile: false };
  const h = desk({
    approvals: {
      pending: () => [card],
      answer: async (c, r, d, from, m) => (answered.push(`${c}/${r} ${d} ${from.kind} ${m ?? "-"}`), true),
      edit: async (_c, _r, raw) => {
        const made = applyControlEdit("browser_open", asked, raw);
        if ("error" in made) return { ok: false, why: "invalid", reason: made.error };
        const v = await gate.recheck!(made.input, made.summary);
        if (v.action === "deny") return { ok: false, why: "blocked", reason: v.reason };
        ran.push(String(made.input.url));
        return { ok: true };
      },
    },
    allowApprovals: () => allow,
  });
  return { ...h, ran, answered, controlLog };
}

test("connector desk Edit: an allowed edit is checked again, runs once (never for a while) and is logged as edited", async () => {
  const { d, ran, answered, controlLog } = await editDesk(true);
  const r = await d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-7", decision: "allow", edit: "https://docs.example/b", forMinutes: 10 }, true);
  assert.deepEqual([r.ok, r.text], [true, "Edited, then allowed once."]);
  assert.deepEqual(ran, ["https://docs.example/b"]);
  assert.deepEqual(answered, [], "no plain allow and no allowance for a while");
  const last = controlLog.last()[0]!;
  assert.deepEqual([last.decision, last.by, last.edited], ["allow", "user", "url: https://docs.example/b"]);
});

test("connector desk Edit: an edit onto a blocked site stays blocked, one onto a new sensitive site is refused, a bad one is invalid", async () => {
  const { d, ran, controlLog } = await editDesk(true);
  const blocked = await d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-7", decision: "allow", edit: "https://bad.example/" }, true);
  assert.equal(blocked.ok, false);
  assert.match(blocked.text!, /edit was refused.*blocked list/);
  assert.deepEqual([controlLog.last()[0]!.decision, controlLog.last()[0]!.by, controlLog.last()[0]!.edited], ["deny", "policy", "url: https://bad.example/"]);
  const sensitive = await d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-7", decision: "allow", edit: "https://bank.example/" }, true);
  assert.equal(sensitive.ok, false);
  assert.match(sensitive.text!, /edit was refused.*sensitive site/);
  const bad = await d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-7", decision: "allow", edit: "javascript:alert(1)" }, true);
  assert.equal(bad.ok, false);
  assert.match(bad.text!, /must start with http/);
  assert.deepEqual(ran, [], "nothing ran");
});

test("connector desk Edit: refused without the user's switch, on a deny, and for a card that is gone", async () => {
  const off = await editDesk(false);
  const r = await off.d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-7", decision: "allow", edit: "https://docs.example/b" }, true);
  assert.equal(r.ok, false);
  assert.match(r.text!, /not let connected apps answer/);
  assert.deepEqual(off.ran, []);
  const on = await editDesk(true);
  assert.match((await on.d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-7", decision: "deny", edit: "https://docs.example/b" }, true)).text!, /an Allow answer/);
  assert.match((await on.d.answer({ queryId: "q", op: "approve", conversationId: "c-4", requestId: "q-9", decision: "allow", edit: "https://docs.example/b" }, true)).text!, /no longer waiting/);
  assert.deepEqual([on.ran, on.answered], [[], []]);
});

test("connector desk: kesher_add_code adds one checked code task and says if the Gemini code chat may take it", async () => {
  const added: Array<Record<string, unknown>> = [];
  const { d } = desk({
    codeLimits: () => ({ allowedPaths: ["apps/**", "packages/*/src/**"], forbiddenPaths: [".github/**"] }),
    addTask: async (t) => (added.push(t), { ...sampleTasks()[0]!, id: "r-9", title: t.title }),
  });
  const q = { queryId: "q", op: "add" as const, kind: "code" as const, title: "Fix label", goal: "Change the label.", executor: "gemini-code", risk: "low" as const, maxFiles: 2, paths: ["apps/web/src/list.ts"], check: "pnpm -s lint" };
  const ok = await d.answer(q, true);
  assert.equal(ok.ok, true);
  assert.match(ok.text!, /Added to the task inbox as r-9\. Eligible for the Gemini code chat/);
  assert.deepEqual(added, [{ title: "Fix label", goal: "Change the label.", executor: "gemini-code", kind: "code", risk: "low", check: "pnpm -s lint", paths: ["apps/web/src/list.ts"], maxFiles: 2 }]);
  // Not eligible for gemini-code: refused, nothing queued.
  const no = await d.answer({ ...q, risk: "high" }, true);
  assert.equal(no.ok, false);
  assert.match(no.text!, /not eligible for the Gemini code chat/);
  // Another executor is queued and told why the Gemini chat cannot take it.
  const other = await d.answer({ ...q, risk: "high", executor: "claude" }, true);
  assert.match(other.text!, /Not eligible for the Gemini code chat: only low-risk/);
  // A forbidden path is refused.
  assert.equal((await d.answer({ ...q, paths: [".github/workflows/x.yml"] }, true)).ok, false);
  assert.equal(added.length, 2);
});

test("connector desk: kesher_add_design for a screen with an open design task names that task; a waiting proposal is said", async () => {
  let open = false;
  const { d } = desk({
    addTask: async (t) => {
      if (t.title.includes("Runs")) throw Object.assign(new Error("A design proposal for this screen waits for review (p-7, Designs tab), so no new design task was made."), { code: 409 });
      const was = open;
      open = true;
      return { ...sampleTasks()[0]!, id: "r-9", title: t.title, kind: "design" as const, ...(was ? { existing: true as const } : {}) };
    },
  });
  const q = { queryId: "q", op: "add" as const, kind: "design", title: "עיצוב: Health", goal: "Design the screen \"Health\"", executor: "antigravity" };
  assert.match((await d.answer(q, true)).text!, /^Added to the task inbox as r-9\./);
  const again = await d.answer(q, true);
  assert.equal(again.ok, true);
  assert.match(again.text!, /already open: r-9\. The change was added to its goal; no new task/);
  const refused = await d.answer({ ...q, title: "עיצוב: Runs" }, true);
  assert.equal(refused.ok, false);
  assert.match(refused.text!, /p-7/);
});

test("connector desk: batch-items lists rows of every kind without briefs; batch-plan counts kinds and never returns the prompt", async () => {
  const mk = (kind: "design" | "research" | "deep" | "code", id: string, o: object = {}) => ({ key: `${kind}:${id}`, kind, id, title: `T ${id}`, category: "2", state: "waiting" as const, chars: 900, ...o });
  const rows = [mk("design", "t1"), mk("research", "12", { state: "sent", category: "0a" }), mk("code", "c1", { held: true })];
  let built: unknown;
  const { d } = desk({
    geminiBatch: {
      list: async () => ({ rows, categories: [], kinds: {}, limits: { maxInFlight: 10, perCopy: 4 }, used: 1 }),
      build: async (sel) => ((built = sel), { copies: [{ index: 1, total: 1, text: "SECRET PROMPT TEXT", ids: ["design:t1"], chars: 21_000 }], held: ["code:c1"], matched: 2, kinds: { design: 1, research: 1 } }),
    },
  });
  const all = await d.answer({ queryId: "q", op: "batch-items" }, true);
  assert.deepEqual(all.tasks!.map((t) => `${t.taskId}:${t.executor}:${t.state}`), ["t1:design:waiting", "12:research:sent", "c1:code:waiting"]);
  assert.match(all.tasks![0]!.title, /^design:t1 /);
  assert.match(all.tasks![2]!.title, /held/);
  assert.deepEqual((await d.answer({ queryId: "q", op: "batch-items", kinds: ["research", "code"], scope: "waiting" }, true)).tasks!.map((t) => t.taskId), ["c1"]);
  assert.deepEqual((await d.answer({ queryId: "q", op: "batch-items", ids: ["research:12"] }, true)).tasks!.map((t) => t.taskId), ["12"]);
  const plan = await d.answer({ queryId: "q", op: "batch-plan", scope: "waiting", kinds: ["design", "research"] }, true);
  assert.equal(plan.ok, true);
  assert.match(plan.text!, /2 item\(s\) \(1 design, 1 research\) fit 1 copy\(ies\).*1 held back/);
  assert.ok(!JSON.stringify(plan).includes("SECRET PROMPT"));
  assert.deepEqual(built, { scope: "waiting", kinds: ["design", "research"] });
  assert.equal((await desk().d.answer({ queryId: "q", op: "batch-items" }, true)).ok, false, "no batch on this PC");
});

test("connector desk: Gemini's batch-claim and batch-done answer with the acknowledgement, without the Claude opt-in; other ops still need it", async () => {
  const asked: unknown[] = [];
  const { d } = desk({
    geminiBatch: {
      list: async () => ({ rows: [], categories: [], kinds: {}, limits: { maxInFlight: 10, perCopy: 4 }, used: 0 }),
      build: async () => ({ copies: [], held: [], matched: 0, kinds: {} }),
      claim: async (a) => (asked.push(a), { accepted: ["design:t1"], taken: ["design:t2"], unknown: [] }),
      finish: async () => ({ matched: ["design:t1"], already: [], unmatched: [], mismatched: [] }),
    },
  });
  const c = await d.answer({ queryId: "q", op: "batch-claim", ids: ["design:t1", "design:t2"], copy: "a-1", plan: "p" }, false);
  assert.equal(c.ok, true);
  assert.match(c.text!, /Accepted \(yours now, do these\): design:t1\..*\n.*another copy.*design:t2/);
  assert.deepEqual(asked, [{ ids: ["design:t1", "design:t2"], copy: "a-1", plan: "p" }]);
  assert.match((await d.answer({ queryId: "q", op: "batch-done", ids: ["design:t1"] }, false)).text!, /1 matched, 0 unmatched/);
  assert.equal((await d.answer({ queryId: "q", op: "batch-items" }, false)).ok, false, "the Claude ops still need the opt-in");
});

test("connector desk: Gemini's batch-get answers one part of a copy without the Claude opt-in; a gone copy is refused in words", async () => {
  const asked: unknown[] = [];
  const { d } = desk({
    geminiBatch: {
      list: async () => ({ rows: [], categories: [], kinds: {}, limits: { maxInFlight: 10, perCopy: 4, copyChars: 7000 }, used: 0, order: [], mode: "connector", remote: true }),
      build: async () => ({ copies: [], held: [], matched: 0, kinds: {}, perCopy: 4, maxChars: 7000, gem: false, mode: "connector", pasted: [] }),
      get: async (a) => (asked.push(a), a.copy === "a-1" ? { doc: "Part one\n", part: 1, parts: 2 } : { error: "Copy b-1 is not offered any more." }),
    },
  });
  const r = await d.answer({ queryId: "q", op: "batch-get", copy: "a-1", part: 1 }, false);
  assert.deepEqual([r.ok, r.doc, r.part, r.parts], [true, "Part one\n", 1, 2]);
  assert.match(r.text!, /call again with part 2/);
  const gone = await d.answer({ queryId: "q", op: "batch-get", copy: "b-1", part: 1 }, false);
  assert.deepEqual([gone.ok, gone.text], [false, "Copy b-1 is not offered any more."]);
  assert.deepEqual(asked, [{ copy: "a-1", part: 1 }, { copy: "b-1", part: 1 }]);
});

test("connector desk: model jobs are listed and acted on only with the opt-in; ComfyUI down says so", async () => {
  const did: string[] = [];
  const jobs = [{ jobId: "p-1", kind: "image" as const, state: "done" as const, title: `fox in ${HOME}/pics`, canRetry: true }];
  const { d } = desk({ modelJobs: { list: async () => jobs, act: async (id, action) => (did.push(`${action} ${id}`), { ok: true, text: "Queued the same job again." }) } });
  const a = await d.answer({ queryId: "q", op: "jobs" }, true);
  assert.equal(a.jobs![0]!.jobId, "p-1");
  assert.ok(!JSON.stringify(a).includes(HOME), "the home folder is scrubbed");
  const r = await d.answer({ queryId: "q", op: "job-action", jobId: "p-1", jobAction: "retry" }, true);
  assert.deepEqual([r.ok, did], [true, ["retry p-1"]]);
  assert.equal((await d.answer({ queryId: "q", op: "job-action", jobId: "p-1", jobAction: "cancel" }, false)).ok, false, "the opt-in gates it");
  assert.deepEqual(did, ["retry p-1"]);
  const down = desk({ modelJobs: { list: async () => undefined, act: async () => ({ ok: false, text: "" }) } });
  const none = await down.d.answer({ queryId: "q", op: "jobs" }, true);
  assert.deepEqual([none.ok, /ComfyUI is not running/.test(none.text!)], [false, true]);
});

test("connector desk: kesher_task carries the changed files read only, with a cut diff", async () => {
  const review = { id: "r-3", files: [{ path: "a.ts", status: "modified", added: 1, removed: 0, binary: false, patch: "@@\n+x".padEnd(9000, "y") }, { path: "b.png", status: "added", added: 0, removed: 0, binary: true }], totalFiles: 2, added: 1, removed: 0, decision: { decision: "approved" } };
  const { d } = desk({ review: async () => review as never });
  const t = (await d.answer({ queryId: "q", op: "task", taskId: "r-3" }, true)).task!;
  assert.deepEqual(t.review!.files.map((f) => [f.path, f.binary]), [["a.ts", false], ["b.png", true]]);
  assert.ok(t.review!.diff!.length <= 6000 && !t.review!.diff!.includes("b.png"));
  assert.equal(t.review!.decision, "approved");
  const { d: plain } = desk();
  assert.equal((await plain.answer({ queryId: "q", op: "task", taskId: "r-3" }, true)).task!.review, undefined);
});

test("connector desk: action done goes to the PC as inbox-built with its note", async () => {
  const notes: Array<string | undefined> = [];
  const { d, did } = desk({ inboxCommand: async (action, taskId, from, _on, note) => (did.push(`${action} ${taskId} ${from.id}`), notes.push(note), { ok: true, text: "Marked as already built." }) });
  const a = await d.answer({ queryId: "q", op: "action", taskId: "r-1", action: "done", note: "commit abc" }, true);
  assert.deepEqual([a.ok, a.text], [true, "Marked as already built."]);
  assert.deepEqual(did, ["inbox-built r-1 connector"]);
  assert.deepEqual(notes, ["commit abc"]);
});

test("ask: a quick answer runs past the fast lane's 5 s limit, has its own minute count, and needs the opt-in", async () => {
  let asked = 0;
  const lane = { softMs: 10, hardMs: 20, staleMs: 1000 };
  const d = new ConnectorDesk({ ask: async (q) => (asked++, await new Promise((r) => setTimeout(r, 60)), { ok: true, text: `ok ${q.prompt}`, model: "freecloud/auto", ms: 60 }) }, Date.now, { home: HOME, username: "someone" }, lane);
  const a = await d.answer({ queryId: "q1", op: "ask", prompt: "move?", maxTokens: 50, prefer: "auto" }, true);
  assert.deepEqual([a.ok, a.ask], [true, { text: "ok move?", model: "freecloud/auto", ms: 60 }]);
  const off = await d.answer({ queryId: "q2", op: "ask", prompt: "x" }, false);
  assert.equal(off.ok, false);
  assert.equal(asked, 1);
  const none = await new ConnectorDesk({}, Date.now, { home: HOME, username: "someone" }).answer({ queryId: "q3", op: "ask", prompt: "x" }, true);
  assert.match(none.text ?? "", /does not answer quick questions/);
});
