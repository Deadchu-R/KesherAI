/**
 * Golden lines for kesherd's history store (store/history.rs): the TypeScript SQLite store runs writes on a made-up
 * history, then its tables and its answers to some reads are written down. Needs `node:sqlite` (Node 22.13+).
 */
import { DatabaseSync } from "node:sqlite";
import { SqliteHistoryStore, type HistoryItem } from "../../../packages/core/src/history-db.js";
import { writeGolden } from "../golden.mjs";

/** Longer than the smallest page cap; written as `<big>` to keep the fixture small. */
const BIG = "b".repeat(70_000);
const cases: unknown[] = [];
const db = new DatabaseSync(":memory:");
const store = new SqliteHistoryStore(db, () => 1_700_000_000_000);

const put = async (item: HistoryItem) => {
  await store.put(item);
  cases.push({ op: "put", item });
};
const remove = async (kind: "chat" | "task" | "research", id: string) => {
  await store.remove(kind, id);
  cases.push({ op: "remove", kind, id });
};
const at = (day: number) => `2026-03-${String(day).padStart(2, "0")}T10:00:00.000Z`;

await put({ kind: "chat", id: "c-1", title: "שלום עולם", updatedAt: at(1), text: `User: מה שלום?\n\nAssistant: ${"מילים ".repeat(60)}המחט כאן\tבסוף`, meta: { chatKind: "chat", modelId: "m/x", messages: 2 } });
await put({ kind: "chat", id: "c-2", title: "Emoji 😀", updatedAt: at(2), text: `${"😀".repeat(100)}y NEEDLE ${"z".repeat(300)}`, meta: { messages: 1 } });
await put({ kind: "task", id: "t-1", title: "100% done_now", updatedAt: at(3), text: "back\\slash and 50% off" });
await put({ kind: "research", id: "r one", title: "Big", updatedAt: at(4), text: BIG });
await put({ kind: "task", id: "t-2", title: "Gone", updatedAt: at(5), text: "soon removed", meta: { status: "done" } });
await put({ kind: "chat", id: "c-1", title: "שלום עולם (2)", updatedAt: at(6), text: "User: again\u00a0\u2028  needle" });
await remove("task", "t-2");
await remove("task", "never-there");
await put({ kind: "task", id: "t-3", title: "Back", updatedAt: at(7), text: "" });
await remove("task", "t-3");
await put({ kind: "task", id: "t-3", title: "Back again", updatedAt: at(8), text: "here" });

for (const r of db.prepare("SELECT kind, id, title, updated_at, saved_at, text, meta, seq FROM history ORDER BY kind, id").all() as object[]) cases.push({ row: Object.values(r) });
for (const r of db.prepare("SELECT kind, id, seq FROM history_deleted ORDER BY kind, id").all() as object[]) cases.push({ dead: Object.values(r) });

cases.push({ op: "get", kind: "chat", id: "c-1", out: await store.get("chat", "c-1") });
cases.push({ op: "get", kind: "research", id: "r one", out: await store.get("research", "r one") });
for (const query of [{}, { kind: "chat" }, { limit: 2 }, { before: at(4) }, { q: "needle" }, { q: "  NEEDLE " }, { q: "המחט" }, { q: "100%" }, { q: "done_now" }, { q: "\\" }, { q: "%" }, { q: "nothing here" }, { q: "needle", kind: "chat", limit: 1 }] as const)
  cases.push({ op: "list", query, out: await store.list(query) });
for (const query of [{}, { since: 3 }, { since: 4, limit: 2 }, { since: 3, maxBytes: 65_536 }, { since: 999 }]) cases.push({ op: "changes", query, out: await store.changes(query) });
for (const kind of ["chat", "task", "research"] as const) cases.push({ op: "stamps", kind, out: Object.fromEntries([...(await store.stamps(kind))].sort()) });
const statements = (of: DatabaseSync) => (of.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all() as Array<{ sql: string }>).map((r) => r.sql);
cases.push({ schema: statements(db) });
// A file from before the change feed: its rows get numbers when the store opens it.
const old = new DatabaseSync(":memory:");
old.exec("CREATE TABLE history (kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, updated_at TEXT NOT NULL, saved_at INTEGER NOT NULL, text TEXT NOT NULL, meta TEXT, PRIMARY KEY (kind, id))");
const legacy = [["task", "b", at(2)], ["chat", "z", at(1)], ["chat", "a", at(2)]];
for (const [kind, id, when] of legacy) old.prepare("INSERT INTO history VALUES (?, ?, 'T', ?, 0, '', NULL)").run(kind!, id!, when!);
new SqliteHistoryStore(old);
cases.push({ legacy, out: old.prepare("SELECT kind, id, seq FROM history ORDER BY seq").all().map((r) => Object.values(r as object)) });
writeGolden("history", JSON.parse(JSON.stringify(cases).replaceAll(BIG, "<big>")) as unknown[]);
