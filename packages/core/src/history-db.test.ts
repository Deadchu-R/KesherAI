import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Conversation, InboxTaskView } from "@kesher/shared";
import {
  chatHistoryItem,
  FileHistoryStore,
  openHistoryStore,
  researchHistoryItem,
  snippetOf,
  SqliteHistoryStore,
  taskHistoryItem,
  wireHistory,
  type HistoryStore,
} from "./history-db.js";
import { waitFor } from "./test-util.js";

function chat(over: Partial<Conversation> = {}): Conversation {
  return {
    id: "c1",
    projectId: null,
    title: "Trip plan",
    kind: "chat",
    modelId: "m",
    mode: "ask",
    messages: [
      { role: "system", content: "secret system prompt" },
      { role: "user", content: "Plan a trip to Eilat" },
      { role: "assistant", content: "", toolCalls: [{ id: "t", name: "web", arguments: {} }] },
      { role: "tool", content: "tool output", toolCallId: "t" },
      { role: "assistant", content: "Here is a plan with snorkeling" },
    ],
    events: [],
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T11:00:00.000Z",
    ...over,
  } as Conversation;
}

function task(over: Partial<InboxTaskView> = {}): InboxTaskView {
  return {
    id: "r-1",
    title: "Add history",
    goal: "Keep everything",
    status: "done",
    runBy: "local",
    branch: "agy/r-1",
    risk: "low",
    from: "claude",
    summary: "Added the store",
    addedAt: 1000,
    endedAt: 5000,
    diff: "huge diff",
    ...over,
  } as unknown as InboxTaskView;
}

test("a chat keeps only its user and assistant text; incognito and test chats are not kept", () => {
  const item = chatHistoryItem(chat())!;
  assert.equal(item.kind, "chat");
  assert.equal(item.text, "User: Plan a trip to Eilat\n\nAssistant: Here is a plan with snorkeling");
  assert.equal(item.meta?.messages, 2);
  assert.equal(chatHistoryItem(chat({ incognito: true })), undefined);
  assert.equal(chatHistoryItem(chat({ test: true })), undefined);
});

test("a task keeps what was asked and what came back, not its diff; a report's title is its first heading", () => {
  const t = taskHistoryItem(task({ researchReport: "# Report\nfindings" }));
  assert.equal(t.updatedAt, new Date(5000).toISOString());
  assert.match(t.text, /Keep everything/);
  assert.match(t.text, /Summary: Added the store/);
  assert.match(t.text, /findings/);
  assert.doesNotMatch(t.text, /huge diff/);
  assert.equal(t.meta?.status, "done");
  assert.equal(researchHistoryItem("2026-12-04-x", "intro\n# Local sync\nbody", "2026-12-04T00:00:00.000Z").title, "Local sync");
  assert.equal(researchHistoryItem("name-only", "no heading", "2026-12-04T00:00:00.000Z").title, "name-only");
});

test("snippetOf shows the passage around the words", () => {
  assert.equal(snippetOf("a  b\nc"), "a b c");
  assert.match(snippetOf(`${"x".repeat(300)} needle here`, "NEEDLE"), /^….*needle here$/);
});

/** The same checks for both backends. */
async function exercise(store: HistoryStore): Promise<void> {
  await store.put(chatHistoryItem(chat())!);
  await store.put(taskHistoryItem(task()));
  await store.put(researchHistoryItem("rep", "# 100% sure_thing\nbody", "2026-12-05T00:00:00.000Z"));

  const all = await store.list();
  assert.deepEqual(all.map((s) => s.id), ["rep", "c1", "r-1"]);
  assert.equal((await store.list({ kind: "chat" })).length, 1);
  // Search in the text, case-insensitive; LIKE's own characters are literal.
  const hits = await store.list({ q: "SNORKEL" });
  assert.deepEqual(hits.map((h) => h.id), ["c1"]);
  assert.match(hits[0]!.snippet, /snorkeling/);
  assert.deepEqual((await store.list({ q: "100%" })).map((h) => h.id), ["rep"]);
  assert.deepEqual(await store.list({ q: "%" }).then((l) => l.map((h) => h.id)), ["rep"]);
  // Paging and limit.
  assert.deepEqual((await store.list({ before: "2026-12-05T00:00:00.000Z" })).map((s) => s.id), ["c1", "r-1"]);
  assert.equal((await store.list({ limit: 1 })).length, 1);

  const got = await store.get("chat", "c1");
  assert.equal(got?.title, "Trip plan");
  assert.match(got!.text, /Eilat/);
  assert.equal((await store.stamps("chat")).get("c1"), "2026-12-01T11:00:00.000Z");

  // Replace, then remove.
  await store.put({ ...got!, title: "Renamed" });
  assert.equal((await store.get("chat", "c1"))?.title, "Renamed");
  await store.remove("chat", "c1");
  assert.equal(await store.get("chat", "c1"), undefined);
  assert.equal((await store.list()).length, 2);
}

test("the SQLite store keeps, lists, searches and removes", async () => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  await exercise(store);
  store.close();
});

test("the file store does the same and its items survive a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "history-"));
  try {
    const store = new FileHistoryStore(join(dir, "history"));
    await exercise(store);
    // Odd ids cannot leave the folder.
    await store.put({ kind: "task", id: "../evil", title: "t", updatedAt: "2026-12-06T00:00:00.000Z", text: "x" });
    const again = new FileHistoryStore(join(dir, "history"));
    assert.deepEqual((await again.list()).map((s) => s.id), ["../evil", "rep", "r-1"]);
    assert.equal((await again.get("task", "../evil"))?.text, "x");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("history.db survives a restart; without node:sqlite the folder is used", async () => {
  const dir = await mkdtemp(join(tmpdir(), "history-"));
  try {
    const a = await openHistoryStore(dir);
    assert.equal(a.backend, "sqlite");
    await a.put(taskHistoryItem(task()));
    a.close();
    const b = await openHistoryStore(dir);
    assert.equal((await b.get("task", "r-1"))?.title, "Add history");
    b.close();
    const c = await openHistoryStore(dir, () => Promise.reject(new Error("No such built-in module: node:sqlite")));
    assert.equal(c.backend, "files");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("wireHistory copies chats after their saves, removes deleted ones, copies changed tasks and research reports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "history-"));
  try {
    await mkdir(join(dir, "research"));
    await writeFile(join(dir, "research", "2026-12-04-r-9.md"), "# Gemini report\ntext");
    const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
    const chats = new Map<string, Conversation>([["c1", chat()]]);
    let libListener: ((c: { kind: "projects" | "conversations"; id: string; deleted: boolean }) => void) | undefined;
    let inboxListener: (() => void) | undefined;
    let tasks = [task()];
    let reads = 0;
    const wire = wireHistory(store, {
      library: {
        onChange: (l) => ((libListener = l), () => (libListener = undefined)),
        items: () => [...chats.values()].map((c) => ({ kind: "conversations" as const, id: c.id, updatedAt: c.updatedAt })),
        getConversation: async (id) => (reads++, chats.get(id)),
      },
      inbox: { onChange: (cb) => ((inboxListener = cb), () => (inboxListener = undefined)), list: async () => tasks },
      researchDir: async () => join(dir, "research"),
      chatDelayMs: 10,
    });

    await wire.backfill();
    assert.deepEqual((await store.list()).map((s) => `${s.kind}:${s.id}`).sort(), ["chat:c1", "research:2026-12-04-r-9", "task:r-1"]);
    // A second backfill reads no unchanged chat again.
    reads = 0;
    await wire.backfill();
    assert.equal(reads, 0);

    // Three quick saves of a new chat are copied once, after the delay.
    chats.set("c2", chat({ id: "c2", title: "Second", updatedAt: "2026-12-02T00:00:00.000Z" }));
    for (let i = 0; i < 3; i++) libListener!({ kind: "conversations", id: "c2", deleted: false });
    assert.equal(await store.get("chat", "c2"), undefined);
    await waitFor(async () => (await store.get("chat", "c2"))?.title === "Second");
    assert.equal(reads, 1);
    assert.equal((await store.get("chat", "c2"))?.title, "Second");

    // Deleted chat: gone from history too.
    chats.delete("c1");
    libListener!({ kind: "conversations", id: "c1", deleted: true });
    await waitFor(async () => (await store.get("chat", "c1")) === undefined);
    assert.equal(await store.get("chat", "c1"), undefined);

    // A task that changed status is written again; a task that left the board stays in history.
    tasks = [task({ id: "r-2", title: "Other", status: "failed" } as Partial<InboxTaskView>)];
    inboxListener!();
    await waitFor(async () => (await store.get("task", "r-2"))?.meta?.status === "failed");
    assert.equal((await store.get("task", "r-2"))?.meta?.status, "failed");
    assert.equal((await store.get("task", "r-1"))?.title, "Add history");

    await wire.research("inbox-report", "# From the inbox\nbody");
    assert.equal((await store.get("research", "inbox-report"))?.title, "From the inbox");

    // stop() writes a chat still waiting.
    libListener!({ kind: "conversations", id: "c2", deleted: false });
    chats.set("c2", chat({ id: "c2", title: "Final", updatedAt: "2026-12-03T00:00:00.000Z" }));
    await wire.stop();
    assert.equal((await store.get("chat", "c2"))?.title, "Final");
    assert.equal(libListener, undefined);
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("wireHistory gathers a burst of inbox saves into one pass over the tasks, and stop() writes a waiting one", async () => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  let inboxListener: (() => void) | undefined;
  let tasks = [task()];
  let lists = 0;
  const wire = wireHistory(store, {
    inbox: { onChange: (cb) => ((inboxListener = cb), () => (inboxListener = undefined)), list: async () => (lists++, tasks) },
    chatDelayMs: 10,
  });
  for (let i = 0; i < 20; i++) inboxListener!();
  assert.equal(lists, 0, "nothing is read during the burst");
  await waitFor(async () => (await store.get("task", "r-1")) !== undefined);
  assert.equal(lists, 1);
  // A save just before stop() is still written by it.
  tasks = [task({ id: "r-3", title: "Late" } as Partial<InboxTaskView>)];
  inboxListener!();
  await wire.stop();
  assert.equal((await store.get("task", "r-3"))?.title, "Late");
});
