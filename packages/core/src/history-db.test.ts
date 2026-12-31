import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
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
  type HistorySources,
  type HistoryStore,
} from "./history-db.js";
import { waitFor } from "./test-util.js";
import { ConversationSearch } from "./conversation-search.js";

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

test("chat search backfills existing history, follows edits and deletions, and falls back for a missing or damaged index", async (t) => {
  const db = new DatabaseSync(":memory:");
  const store = new SqliteHistoryStore(db);
  const at = "2026-12-31T10:00:00Z";
  let saved = chat({ events: [{ type: "user", seq: 2, at, text: "Snorkeling plans" }] });
  await store.put(chatHistoryItem(saved)!);
  const before = await store.changes();
  let listed = true;
  let reads = 0;
  type ChangeListener = Parameters<NonNullable<HistorySources["library"]>["onChange"]>[0];
  let changed: ChangeListener | undefined;
  const library = {
    listConversations: () => listed ? [saved] : [],
    items: () => listed ? [{ kind: "conversations" as const, id: saved.id, updatedAt: saved.updatedAt }] : [],
    onChange: (listener: ChangeListener) => {
      changed = listener;
      return () => { changed = undefined; };
    },
    getConversation: async () => {
      reads++;
      return saved;
    },
  };
  const wire = wireHistory(store, { library, chatDelayMs: 1 });
  t.after(async () => {
    await wire.stop();
    store.close();
  });
  const search = new ConversationSearch(library as never);
  assert.equal((await search.search("snorkeling"))[0]?.seq, 2);
  assert.equal(reads, 1);
  await wire.backfill();
  assert.deepEqual(await store.changes(), before, "index-only backfill leaves the history feed alone");
  reads = 0;
  assert.equal((await new ConversationSearch(library as never).search("snorkeling"))[0]?.seq, 2);
  assert.equal(reads, 0);

  saved = chat({ title: "Kayaking", updatedAt: at, events: [{ type: "assistant", seq: 4, turn: 1, at, text: "Coral bay" }] });
  changed!({ kind: "conversations", id: saved.id, deleted: false });
  assert.equal((await search.search("kayaking"))[0]?.title, "Kayaking");
  await waitFor(() => Boolean(db.prepare("SELECT id FROM chat_search_v1 WHERE stamp = ?").get(saved.updatedAt)));
  reads = 0;
  assert.deepEqual(await search.search("snorkeling"), []);
  assert.equal((await search.search("coral"))[0]?.seq, 4);
  assert.equal(reads, 0);

  db.exec("UPDATE chat_passage_v1 SET passage = 'damaged'");
  assert.equal((await new ConversationSearch(library as never).search("coral"))[0]?.seq, 4);
  assert.equal(reads, 1);
  listed = false;
  changed!({ kind: "conversations", id: saved.id, deleted: true });
  assert.deepEqual(await search.search("coral"), []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM chat_search_v1").get()?.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM chat_term_v1").get()?.n, 0);
});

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

test("a long SQLite search lets other work run and still answers newest first", async (t) => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  const filler = "a".repeat(1024 * 1024);
  for (let i = 0; i < 40; i++) {
    await store.put({ kind: "chat", id: `c${i}`, title: "t", updatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), text: `${filler}${i % 20 === 0 ? " needle" : ""}` });
  }
  // Each row "takes" 4 ms: a fast machine reads all 40 within one slice of real time, and nothing would yield.
  let clock = 0;
  t.mock.method(performance, "now", () => (clock += 4));
  let turned = false;
  setImmediate(() => (turned = true));
  const hits = await store.list({ q: "needle" });
  assert.deepEqual(hits.map((h) => h.id), ["c20", "c0"]);
  assert.equal(turned, true);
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

/** The change feed, the same for both backends: numbers grow, deletions leave tombstones, pages are bounded. */
async function exerciseChanges(store: HistoryStore): Promise<void> {
  const at = "2026-12-01T00:00:00.000Z";
  await store.put({ kind: "chat", id: "a", title: "A", updatedAt: at, text: "one" });
  await store.put({ kind: "task", id: "b", title: "B", updatedAt: at, text: "two" });
  const first = await store.changes();
  assert.deepEqual(first.changes.map((c) => [c.kind, c.id, c.item?.text]), [["chat", "a", "one"], ["task", "b", "two"]]);
  assert.equal(first.more, false);
  assert.ok(first.changes[0]!.seq < first.changes[1]!.seq);
  assert.equal(first.next, first.changes[1]!.seq);
  // Nothing new: an empty page that keeps the cursor.
  assert.deepEqual(await store.changes({ since: first.next }), { changes: [], next: first.next, more: false, last: first.next });

  // Only what changed after the cursor travels: a rewrite and a deletion (a tombstone, no text).
  await store.put({ kind: "chat", id: "a", title: "A2", updatedAt: at, text: "one more" });
  await store.remove("task", "b");
  await store.remove("task", "never-there");
  const delta = await store.changes({ since: first.next });
  assert.deepEqual(delta.changes.map((c) => [c.id, c.deleted ?? false, c.item?.title]), [["a", false, "A2"], ["b", true, undefined]]);
  // Written again after its deletion: no tombstone any more.
  await store.put({ kind: "task", id: "b", title: "B again", updatedAt: at, text: "back" });
  const all = await store.changes();
  assert.deepEqual(all.changes.map((c) => [c.id, c.deleted ?? false]), [["a", false], ["b", false]]);

  // Bounded pages: the limit, and the byte cap (one big item always goes alone).
  for (let i = 0; i < 5; i++) await store.put({ kind: "research", id: `r${i}`, title: "R", updatedAt: at, text: "x".repeat(40_000) });
  const page = await store.changes({ since: delta.next, limit: 2 });
  assert.equal(page.changes.length, 2);
  assert.equal(page.more, true);
  const capped = await store.changes({ since: delta.next, maxBytes: 64 * 1024 });
  assert.ok(capped.changes.length >= 1 && capped.changes.length < 6, `${capped.changes.length}`);
  assert.equal(capped.more, true);
  let cursor = 0;
  const seen: string[] = [];
  for (let guard = 0; guard < 20; guard++) {
    const p = await store.changes({ since: cursor, limit: 2 });
    seen.push(...p.changes.map((c) => c.id));
    cursor = p.next;
    if (!p.more) break;
  }
  assert.deepEqual(seen, ["a", "b", "r0", "r1", "r2", "r3", "r4"]);
}

test("the SQLite change feed: numbers, tombstones and bounded pages", async () => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  await exerciseChanges(store);
  store.close();
});

test("the file store's change feed does the same, and its numbers and tombstones survive a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "history-"));
  try {
    const store = new FileHistoryStore(join(dir, "history"));
    await exerciseChanges(store);
    await store.remove("chat", "a");
    const before = await store.changes();
    const again = new FileHistoryStore(join(dir, "history"));
    assert.deepEqual(await again.changes(), before);
    // A new write after the restart gets a bigger number than any before it.
    await again.put({ kind: "chat", id: "z", title: "Z", updatedAt: "2026-12-02T00:00:00.000Z", text: "z" });
    const after = await again.changes({ since: before.next });
    assert.deepEqual(after.changes.map((c) => c.id), ["z"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rows saved before the change feed get numbers on first open, oldest first (both backends)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "history-"));
  try {
    // An old history.db: the table without its seq column.
    const file = join(dir, "history.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE history (kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, updated_at TEXT NOT NULL, saved_at INTEGER NOT NULL, text TEXT NOT NULL, meta TEXT, PRIMARY KEY (kind, id))");
    old.prepare("INSERT INTO history VALUES (?, ?, ?, ?, 0, ?, NULL)").run("chat", "new", "N", "2026-12-03T00:00:00.000Z", "n");
    old.prepare("INSERT INTO history VALUES (?, ?, ?, ?, 0, ?, NULL)").run("task", "old", "O", "2026-11-01T00:00:00.000Z", "o");
    old.close();
    const db = new SqliteHistoryStore(new DatabaseSync(file));
    assert.deepEqual((await db.changes()).changes.map((c) => [c.id, c.seq]), [["old", 1], ["new", 2]]);
    await db.put({ kind: "chat", id: "x", title: "X", updatedAt: "2026-12-04T00:00:00.000Z", text: "x" });
    assert.deepEqual((await db.changes({ since: 2 })).changes.map((c) => [c.id, c.seq]), [["x", 3]]);
    db.close();

    // Old item files (no seq inside) are numbered and rewritten once.
    const folder = join(dir, "history");
    await mkdir(join(folder, "chat"), { recursive: true });
    await writeFile(join(folder, "chat", "b.json"), JSON.stringify({ kind: "chat", id: "b", title: "B", updatedAt: "2026-12-02T00:00:00.000Z", text: "b" }));
    await writeFile(join(folder, "chat", "a.json"), JSON.stringify({ kind: "chat", id: "a", title: "A", updatedAt: "2026-12-01T00:00:00.000Z", text: "a" }));
    const files = new FileHistoryStore(folder);
    const page = await files.changes();
    assert.deepEqual(page.changes.map((c) => [c.id, c.seq]), [["a", 1], ["b", 2]]);
    assert.deepEqual(await new FileHistoryStore(folder).changes(), page);
    assert.equal((await files.get("chat", "a"))?.title, "A");
    assert.equal("seq" in ((await files.get("chat", "a")) ?? {}), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the folder store reads a compressed item back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-history-gz-"));
  const item = chatHistoryItem(chat({ messages: [{ role: "user", content: "long text ".repeat(20_000) }] }))!;
  await new FileHistoryStore(dir).put(item);
  assert.equal((await new FileHistoryStore(dir).get("chat", "c1"))?.text, item.text);
  await rm(dir, { recursive: true, force: true });
});

test("wireHistory forgets a task that left the inbox: when it comes back it is copied again", async () => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  let puts = 0;
  const put = store.put.bind(store);
  store.put = async (item) => (puts++, put(item));
  let tasks = [task()];
  const wire = wireHistory(store, { inbox: { onChange: () => () => undefined, list: async () => tasks } });
  await wire.backfill();
  await wire.backfill();
  assert.equal(puts, 1);
  tasks = [];
  await wire.backfill();
  tasks = [task()];
  await wire.backfill();
  assert.equal(puts, 2);
  wire.stop();
  store.close();
});

test("the file store's index keeps its own copies, not the whole text of every item", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const dir = await mkdtemp(join(tmpdir(), "kesher-history-mem-"));
  try {
    const store = new FileHistoryStore(join(dir, "history"));
    await store.list();
    gc();
    const before = process.memoryUsage().heapUsed;
    // Hebrew, so each character takes two bytes: 40 items hold 40 MB of text between them.
    for (let i = 0; i < 40; i++) await store.put({ kind: "chat", id: `m${i}`, title: `chat ${i}`, updatedAt: new Date(i * 1000).toISOString(), text: `שיחה ${i} `.repeat(70_000) });
    gc();
    gc();
    const grown = process.memoryUsage().heapUsed - before;
    assert.ok(grown < 15_000_000, `the index holds ${Math.round(grown / 1e6)} MB`);
    assert.equal((await store.list({ q: "שיחה 7", limit: 1 })).length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
