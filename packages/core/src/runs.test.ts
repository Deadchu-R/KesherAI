import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, InboxTaskView, RunView } from "@kesher/shared";
import { Library } from "./library.js";
import { archiveOldRuns, deleteArchivedRunLogs, listRuns, markOldRunChats, parseRunStates, runActivity, runStepsReader, transcriptOf } from "./runs.js";
import { createKesherServer } from "./server.js";

const at = "2026-11-20T10:00:00.000Z";
const conv = (id: string, title: string, extra: Partial<Conversation> = {}): Conversation => ({ id, projectId: null, title, kind: "code", modelId: "opencode-go/mimo", mode: "auto", messages: [], events: [], createdAt: at, updatedAt: at, ...extra });

test("the one-time migration marks the inbox's old run chats, and only once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-runs-"));
  const lib = new Library(join(dir, "library"), () => undefined);
  await lib.load();
  await lib.saveConversation(conv("a", "◈ OpenCode Go · Fix the login", { worktree: { repo: "r", path: "/wt/proj/ocgo-t-1-1", branch: "ocgo/t-1", base: "main" } }));
  await lib.saveConversation(conv("b", "👻 GhostCLI · Write tests", { workspace: "C:\\wt\\proj\\gcli-t-2-3" }));
  // A chat the user opened and titled like a run (no inbox folder) stays a chat.
  await lib.saveConversation(conv("d", "◈ OpenCode Go · my notes", { workspace: "/home/me/notes" }));
  await lib.saveConversation(conv("e", "◈ OpenCode Go · forgotten task", { workspace: "/wt/proj/ocgo-t-99-1" }));
  await lib.saveConversation(conv("c", "My own chat about ◈ symbols"));
  const marker = join(dir, "runs-migrated.json");
  // Its end is when it was last saved before the migration (saving sets the time).
  const last = Date.parse(lib.summary("a")!.updatedAt);
  assert.equal(await markOldRunChats(lib, marker, new Set(["t-1", "t-2"])), 2);
  assert.deepEqual((await lib.getConversation("a"))?.run, { executor: "opencode", model: "opencode-go/mimo", status: "done", branch: "ocgo/t-1", startedAt: Date.parse(at), endedAt: last });
  assert.equal((await lib.getConversation("b"))?.run?.executor, "ghostcli");
  for (const id of ["c", "d", "e"]) assert.equal(lib.summary(id)?.run, undefined, id);
  assert.equal(lib.listConversations().filter((x) => !x.run).length, 3);
  // A run the user continued as a chat (mark off) is not marked again on the next start.
  const { run: _r, ...a } = (await lib.getConversation("a"))!;
  await lib.saveConversation(a);
  assert.equal(await markOldRunChats(lib, marker, new Set(["t-1", "t-2"])), 0);
  assert.equal(lib.summary("a")?.run, undefined);
});

test("the migration waits (no marker) while the inbox's tasks are unknown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-runs-"));
  const lib = new Library(join(dir, "library"), () => undefined);
  await lib.load();
  await lib.saveConversation(conv("a", "◈ OpenCode Go · Fix", { workspace: "/wt/p/ocgo-t-1-1" }));
  const marker = join(dir, "runs-migrated.json");
  assert.equal(await markOldRunChats(lib, marker, undefined), 0);
  assert.equal(await markOldRunChats(lib, marker, new Set(["t-1"])), 1);
});

test("archiveOldRuns: finished runs over 30 days get archivedAt, the rest stay; archived ones leave the list", async () => {
  const day = 86_400_000;
  const now = 100 * day;
  const run = (id: string, status: "working" | "done" | "failed", endedAt: number, extra = {}) => ({ ...conv(id, "x", { workspace: `/wt/${id}` }), run: { executor: "opencode", model: "m", status, startedAt: endedAt - 1000, endedAt, ...extra } });
  const sums = [run("old-done", "done", now - 31 * day), run("old-failed", "failed", now - 40 * day), run("fresh", "done", now - 29 * day), run("stale-working", "working", now - 60 * day), run("again", "done", now - 50 * day, { archivedAt: 5 })];
  const patched: string[] = [];
  const folders = await archiveOldRuns({ listConversations: () => sums }, async (id, patch) => {
    patched.push(id);
    sums.find((x) => x.id === id)!.run.archivedAt = patch.archivedAt;
  }, now);
  assert.deepEqual(patched, ["old-done", "old-failed"]);
  assert.deepEqual(folders, ["/wt/old-done", "/wt/old-failed"]);
  const src = { library: { listConversations: () => sums }, approvals: () => new Set<string>(), tasks: async () => [] };
  assert.deepEqual((await listRuns(src)).map((r) => r.id).sort(), ["fresh", "stale-working"]);
  assert.deepEqual((await listRuns(src, { archived: true })).map((r) => r.id).sort(), ["again", "old-done", "old-failed"]);
});

test("archiveOldRuns drops the step log immediately and keeps the summary", async () => {
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-archive-")), autodetect: false, pluginRoots: [] });
  try {
    const { library, conversations } = server.services;
    const now = Date.now();
    const endedAt = now - 31 * 86_400_000;
    const messages = [{ role: "assistant", content: "Fixed the login." }] as unknown as Conversation["messages"];
    await library.saveConversation(conv("finished", "Fix login", {
      run: { executor: "opencode", model: "m", status: "done", startedAt: endedAt - 1000, endedAt },
      events: [{ type: "text", text: "step" }] as unknown as Conversation["events"],
      messages,
    }));
    await archiveOldRuns(library, (id, patch) => conversations.setRun(id, patch), now);
    const saved = await library.getConversation("finished");
    assert.deepEqual(saved?.events, []);
    assert.deepEqual(saved?.messages, messages);
    assert.equal(saved?.run?.archivedAt, now);
    assert.equal(saved?.run?.logDeletedAt, now);
  } finally {
    await server.close();
  }
});

test("deleteArchivedRunLogs: the step log goes 7 days after archiving, the messages and the mark stay, once only", async () => {
  const day = 86_400_000;
  const now = Date.now();
  const dir = await mkdtemp(join(tmpdir(), "kesher-runlog-"));
  const lib = new Library(join(dir, "library"), () => undefined);
  await lib.load();
  const events = [{ type: "text", text: "step" }] as unknown as Conversation["events"];
  const run = (archivedAt?: number) => ({ executor: "opencode", model: "m", status: "done" as const, startedAt: 1, endedAt: 2, ...(archivedAt ? { archivedAt } : {}) });
  const messages = [{ role: "assistant", content: "Done: fixed the login." }] as unknown as Conversation["messages"];
  await lib.saveConversation(conv("old", "x", { events, messages, run: run(now - 8 * day) }));
  await lib.saveConversation(conv("recent", "x", { events, run: run(now - 2 * day) }));
  await lib.saveConversation(conv("live", "x", { events, run: { ...run(), status: "working" } }));
  assert.deepEqual(await deleteArchivedRunLogs(lib, now), ["old"]);
  const old = await lib.getConversation("old");
  assert.deepEqual(old?.events, []);
  assert.equal(old?.messages.length, 1);
  assert.equal(old?.run?.logDeletedAt, now);
  assert.equal(old?.run?.archivedAt, now - 8 * day);
  assert.equal((await lib.getConversation("recent"))?.events.length, 1);
  assert.equal((await lib.getConversation("live"))?.events.length, 1);
  assert.deepEqual(await deleteArchivedRunLogs(lib, now + day), []);
});

test("runs list newest first; the newest run of a task takes its status and last step; filters work", async () => {
  const sums = [
    conv("old", "◈ OpenCode Go · T1", { run: { executor: "opencode", model: "m1", taskId: "t1", status: "working", startedAt: 1 } }),
    conv("new", "◈ OpenCode Go · T1", { run: { executor: "opencode", model: "m2", taskId: "t1", status: "working", branch: "ocgo/t1-r2", startedAt: 5 } }),
    conv("ask", "x", { run: { executor: "ghostcli", model: "g", taskId: "t2", status: "working", startedAt: 3 } }),
    conv("chat", "a chat"),
  ];
  const tasks = [
    { id: "t1", title: "Task one", status: "failed", endedAt: 9, stepLog: [{ tool: "edit_file", target: "a.ts", at: 8 }] },
    { id: "t2", title: "Task two", status: "running" },
  ] as unknown as InboxTaskView[];
  const src = { library: { listConversations: () => sums }, approvals: () => new Set(["ask"]), tasks: async () => tasks };
  const all = await listRuns(src);
  assert.deepEqual(all.map((r) => [r.id, r.state]), [["new", "failed"], ["ask", "approval"], ["old", "working"]]);
  const n = all[0]!;
  assert.deepEqual({ title: n.title, conv: n.conversationId, branch: n.branch, last: n.lastStep?.target, ended: n.endedAt }, { title: "Task one", conv: "new", branch: "ocgo/t1-r2", last: "a.ts", ended: 9 });
  // An older run of the same task keeps its own mark (the task's outcome is the newest run's).
  assert.equal(all[2]!.lastStep, undefined);
  assert.deepEqual((await listRuns(src, { states: ["approval"] })).map((r) => r.id), ["ask"]);
  assert.deepEqual((await listRuns(src, { taskId: "t1" })).map((r) => r.id), ["new", "old"]);
  assert.equal((await listRuns(src, { limit: 1 })).length, 1);
  assert.deepEqual(parseRunStates("working, approval,bogus"), ["working", "approval"]);
});

test("runs list: the newest run of a task carries the agent's step list; the reader caches by updatedAt", async () => {
  const sums = [
    conv("old", "x", { run: { executor: "opencode", model: "m", taskId: "t1", status: "done", startedAt: 1 } }),
    conv("new", "x", { run: { executor: "opencode", model: "m", taskId: "t1", status: "working", startedAt: 5 } }),
  ];
  const events: Record<string, unknown[]> = {
    new: [{ type: "todo", items: [{ id: "1", title: "Read", state: "done" }, { id: "2", title: "Edit", state: "in_progress", activeForm: "Editing a.ts" }, { id: "3", title: "Test", state: "pending" }] }],
    old: [{ type: "todo", items: [{ id: "1", title: "Read", state: "done" }] }],
  };
  let reads = 0;
  const steps = runStepsReader({ getConversation: async (id: string) => (reads++, { events: events[id] }) as never });
  const src = { library: { listConversations: () => sums }, approvals: () => new Set<string>(), tasks: async () => [], steps };
  const all = await listRuns(src);
  assert.deepEqual(all.find((r) => r.id === "new")!.steps, { done: 1, total: 3, current: "Editing a.ts" });
  assert.equal(all.find((r) => r.id === "old")!.steps, undefined);
  await listRuns(src);
  assert.equal(reads, 1, "unchanged conversation is not read again");
  sums[1]!.updatedAt = "later";
  await listRuns(src);
  assert.equal(reads, 2);
});

test("run steps of an open chat come from memory, the file is not read", async () => {
  let reads = 0;
  const mem = [{ type: "todo", items: [{ id: "1", title: "Read", state: "done" }, { id: "2", title: "Edit", state: "pending" }] }];
  const steps = runStepsReader({ getConversation: async () => (reads++, { events: [] }) as never }, (id) => (id === "live" ? (mem as never) : undefined));
  assert.deepEqual(await steps("live", "t1"), { done: 1, total: 2 });
  assert.deepEqual(await steps("live", "t2"), { done: 1, total: 2 });
  assert.equal(reads, 0);
  await steps("saved", "t1");
  assert.equal(reads, 1);
});

test("live edits count hunk lines and expose only outstanding requests", () => {
  const events = [
    { type: "tool_call", name: "edit_file", callId: "a", input: { path: "a.ts" } },
    { type: "tool_result", callId: "a", ok: true, diff: "--- a.ts\n+++ a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+++value" },
    { type: "tool_call", name: "check", callId: "b", input: {} },
    { type: "approval_request", requestId: "old" },
    { type: "approval_request", requestId: "open" },
  ];
  const live = runActivity(events as never, new Set(["open"]));
  assert.equal(live.current, "check");
  assert.deepEqual(live.changes, [{ path: "a.ts", added: 2, removed: 1 }]);
  assert.deepEqual(live.approvals, [events[4]]);
  const files = [{ path: "a.ts", added: 1, removed: 0 }];
  const finished = runActivity([...events, { type: "receipt", files }] as never, new Set());
  assert.deepEqual(finished.changes, files);
  assert.deepEqual(finished.approvals, []);
});

test("a run's transcript: messages, one line per tool step (its target only), errors", () => {
  const lines = transcriptOf([
    { seq: 1, type: "user", text: "Do it" },
    { seq: 2, type: "tool_call", callId: "c", name: "write_file", input: { path: "a.ts", content: "secret body" } },
    { seq: 3, type: "assistant", turn: 1, text: "Done." },
    { seq: 4, type: "status", status: "error", message: "429" },
  ] as never);
  assert.deepEqual(lines, [{ role: "user", text: "Do it" }, { role: "tool", text: "write_file a.ts" }, { role: "assistant", text: "Done." }, { role: "error", text: "429" }]);
});

test("the chat list leaves runs out; /api/runs lists them; Continue as a chat puts one back in the list", async () => {
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-runs-srv-")), autodetect: false, pluginRoots: [] });
  const app = server.app;
  try {
    const chats = server.services.conversations;
    const run = await chats.create({ kind: "chat", modelId: "x/m", title: "◈ OpenCode Go · Fix it", run: { executor: "opencode", model: "x/m", taskId: "t9", status: "working", branch: "ocgo/t9", startedAt: Date.now() } });
    const mine = await chats.create({ kind: "chat", modelId: "x/m", title: "Mine" });
    const ids = async (url: string) => ((await app.inject({ url })).json() as Array<{ id: string }>).map((c) => c.id);
    assert.deepEqual(await ids("/api/conversations"), [mine.id]);
    assert.deepEqual((await ids("/api/conversations?runs=1")).sort(), [mine.id, run.id].sort());

    const runs = (await app.inject({ url: "/api/runs" })).json() as RunView[];
    assert.deepEqual(runs.map((r) => ({ id: r.id, conv: r.conversationId, title: r.title, state: r.state, branch: r.branch, ex: r.executor })), [{ id: run.id, conv: run.id, title: "Fix it", state: "working", branch: "ocgo/t9", ex: "opencode" }]);
    assert.deepEqual(await ids("/api/runs?status=done"), []);
    assert.equal(((await app.inject({ url: `/api/runs/${run.id}` })).json() as RunView).conversationId, run.id);
    assert.equal((await app.inject({ url: `/api/runs/${mine.id}` })).statusCode, 404);
    assert.deepEqual((await app.inject({ url: `/api/runs/${run.id}/transcript` })).json(), { lines: [], activity: { approvals: [], changes: [], receipt: false } });

    // The run ends: its mark says how.
    await chats.setRun(run.id, { status: "done", endedAt: Date.now() });
    assert.deepEqual(await ids("/api/runs?status=done"), [run.id]);

    const res = await app.inject({ method: "POST", url: `/api/runs/${run.id}/continue` });
    assert.deepEqual(res.json(), { conversationId: run.id });
    assert.deepEqual((await ids("/api/conversations")).sort(), [mine.id, run.id].sort());
    assert.deepEqual(await ids("/api/runs"), []);
    assert.equal((await app.inject({ method: "POST", url: `/api/runs/${run.id}/continue` })).statusCode, 404);
  } finally {
    await server.close();
  }
});
