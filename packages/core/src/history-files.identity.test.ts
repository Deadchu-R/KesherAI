/**
 * The identity cases of `FileHistoryStore` for the Rust port (apps/kesherd/crates/kesher-core/tests/history_files.rs):
 * each case is a few calls on one store in a temporary folder, then the folder's files as they stand. Made-up data only.
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { FileHistoryStore, type HistoryItem, type HistoryKind } from "./history-db.js";

type Op =
  | { op: "put"; item: HistoryItem }
  | { op: "remove"; kind: HistoryKind; id: string }
  | { op: "get"; kind: HistoryKind; id: string }
  | { op: "list"; query?: { kind?: HistoryKind; q?: string; before?: string; limit?: number } }
  | { op: "stamps"; kind: HistoryKind }
  | { op: "changes"; query?: { since?: number; limit?: number; maxBytes?: number } }
  | { op: "restart" };

interface Input {
  label: string;
  /** Files to put in the folder before the first store opens it (path under the folder, text). */
  files?: Record<string, string>;
  ops: Op[];
}

const AT = "2026-12-01T00:00:00.000Z";
const item = (kind: HistoryKind, id: string, title: string, text: string, updatedAt = AT, meta?: Record<string, unknown>): HistoryItem =>
  meta === undefined ? { kind, id, title, updatedAt, text } : { kind, id, title, updatedAt, text, meta };

async function listing(root: string, dir = root): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listing(root, path)));
    else {
      const bytes = await readFile(path);
      out.push([relative(root, path).replaceAll("\\", "/"), bytes[0] === 0x1f && bytes[1] === 0x8b ? "<gzip>" : bytes.toString("utf8")]);
    }
  }
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

async function run(input: Input) {
  const root = await mkdtemp(join(tmpdir(), "history-files-"));
  try {
    for (const [path, text] of Object.entries(input.files ?? {})) {
      const full = join(root, path);
      await mkdir(join(full, ".."), { recursive: true });
      await writeFile(full, text, "utf8");
    }
    let store = new FileHistoryStore(root);
    const results: unknown[] = [];
    for (const op of input.ops) {
      try {
        if (op.op === "put") await store.put(op.item);
        else if (op.op === "remove") await store.remove(op.kind, op.id);
        else if (op.op === "get") results.push((await store.get(op.kind, op.id)) ?? null);
        else if (op.op === "list") results.push(await store.list(op.query));
        else if (op.op === "stamps") results.push(Object.fromEntries(await store.stamps(op.kind)));
        else if (op.op === "changes") results.push(await store.changes(op.query));
        else if (op.op === "restart") store = new FileHistoryStore(root);
      } catch (e) {
        results.push({ error: String(e) });
      }
    }
    return { results, files: await listing(root) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function inputs(): Input[] {
  const all: Input[] = [];
  const add = (label: string, more: Input) => all.push({ label, ...more });
  const chat = item("chat", "c1", "Trip plan", "User: Plan a trip to Eilat\n\nAssistant: Here is a plan with snorkeling", "2026-12-01T11:00:00.000Z", { chatKind: "chat", modelId: "m", messages: 2 });
  const task = item("task", "r-1", "Add history", "Keep everything\n\nSummary: Added the store", "2026-12-01T13:46:40.000Z", { status: "done" });
  const research = item("research", "rep", "100% sure_thing", "body", "2026-12-05T00:00:00.000Z");

  add("empty: list, get, stamps, changes", { ops: [{ op: "list" }, { op: "get", kind: "chat", id: "nope" }, { op: "stamps", kind: "chat" }, { op: "changes" }] });
  add("put, list, get, stamps", { ops: [{ op: "put", item: chat }, { op: "put", item: task }, { op: "put", item: research }, { op: "list" }, { op: "get", kind: "chat", id: "c1" }, { op: "stamps", kind: "chat" }, { op: "stamps", kind: "task" }] });
  add("search: case, literal %, _, backslash", { ops: [{ op: "put", item: research }, { op: "put", item: item("chat", "c2", "100% \\_x", "a % b _ c", "2026-12-02T00:00:00.000Z") }, { op: "list", query: { q: "100%" } }, { op: "list", query: { q: "%" } }, { op: "list", query: { q: "_" } }, { op: "list", query: { q: "\\" } }, { op: "list", query: { q: "  " } }] });
  add("list: kind, before, limit", { ops: [{ op: "put", item: chat }, { op: "put", item: task }, { op: "put", item: research }, { op: "list", query: { kind: "chat" } }, { op: "list", query: { before: "2026-12-05T00:00:00.000Z" } }, { op: "list", query: { limit: 1 } }, { op: "list", query: { limit: 0 } }, { op: "list", query: { limit: 999 } }] });
  add("replace, then remove; remove absent", { ops: [{ op: "put", item: chat }, { op: "put", item: { ...chat, title: "Renamed" } }, { op: "get", kind: "chat", id: "c1" }, { op: "remove", kind: "chat", id: "c1" }, { op: "remove", kind: "chat", id: "c1" }, { op: "get", kind: "chat", id: "c1" }, { op: "list" }] });
  add("changes: numbers, tombstone, rewrite", { ops: [{ op: "put", item: chat }, { op: "put", item: task }, { op: "changes" }, { op: "put", item: { ...chat, title: "A2" } }, { op: "remove", kind: "task", id: "r-1" }, { op: "remove", kind: "task", id: "never" }, { op: "changes", query: { since: 2 } }, { op: "put", item: { ...task, title: "B again" } }, { op: "changes" }] });
  add("changes: bounded pages", { ops: [{ op: "put", item: chat }, { op: "put", item: task }, { op: "changes", query: { since: 2, limit: 1 } }, { op: "changes", query: { since: 2, maxBytes: 64 * 1024 } }, { op: "changes", query: { since: 0, limit: 0 } }] });
  add("restart keeps items, numbers and tombstones", { ops: [{ op: "put", item: chat }, { op: "put", item: task }, { op: "remove", kind: "task", id: "r-1" }, { op: "restart" }, { op: "list" }, { op: "changes" }, { op: "put", item: item("chat", "z", "Z", "z", "2026-12-02T00:00:00.000Z") }, { op: "changes", query: { since: 3 } }] });
  add("odd ids stay in the folder", { ops: [{ op: "put", item: item("task", "../evil", "t", "x", "2026-12-06T00:00:00.000Z") }, { op: "put", item: item("chat", ".hidden", "h", "y", "2026-12-06T00:00:00.000Z") }, { op: "put", item: item("chat", "a/b\\c:d", "p", "z", "2026-12-06T00:00:00.000Z") }, { op: "get", kind: "task", id: "../evil" }, { op: "get", kind: "chat", id: ".hidden" }, { op: "get", kind: "chat", id: "a/b\\c:d" }, { op: "list" }] });
  add("hebrew title and text", { ops: [{ op: "put", item: item("chat", "he1", "שיחה בעברית", "שלום עולם\n\nשאלה ותשובה", "2026-12-03T00:00:00.000Z") }, { op: "list", query: { q: "שלום" } }, { op: "get", kind: "chat", id: "he1" }] });
  add("wrong types in files are skipped", {
    files: {
      "chat/bad.json": '{"kind":"chat","id":7,"title":"T","updatedAt":"2026-12-01T00:00:00.000Z","text":"x"}',
      "chat/ok.json": '{"kind":"chat","id":"ok","title":"OK","updatedAt":"2026-12-01T00:00:00.000Z","text":"ok"}',
      "chat/notjson.json": "{nope",
      "chat/unknown.json": '{"kind":"other","id":"u","title":"U","updatedAt":"2026-12-01T00:00:00.000Z","text":"u"}',
      "deleted.json": '[{"kind":"chat","id":"gone","seq":9},{"kind":"chat","id":"bad","seq":"x"},{"kind":"chat","id":3,"seq":1}]',
    },
    ops: [{ op: "list" }, { op: "changes" }, { op: "put", item: chat }, { op: "changes" }],
  });
  add("legacy files without seq get numbers oldest first", {
    files: {
      "chat/b.json": '{"kind":"chat","id":"b","title":"B","updatedAt":"2026-12-02T00:00:00.000Z","text":"b"}',
      "chat/a.json": '{"kind":"chat","id":"a","title":"A","updatedAt":"2026-12-01T00:00:00.000Z","text":"a"}',
    },
    ops: [{ op: "changes" }, { op: "get", kind: "chat", id: "a" }, { op: "restart" }, { op: "changes" }],
  });
  add("empty text and empty title", { ops: [{ op: "put", item: item("chat", "e", "", "", AT) }, { op: "list" }, { op: "get", kind: "chat", id: "e" }] });
  add("long text is gzipped and read back", { ops: [{ op: "put", item: item("chat", "big", "Big", "long text ".repeat(20_000), "2026-12-04T00:00:00.000Z") }, { op: "restart" }, { op: "get", kind: "chat", id: "big" }] });
  return all;
}

test("history_files identity cases", async () => {
  const cases: unknown[] = [];
  for (const input of inputs()) cases.push({ in: input, out: await run(input) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("history_files", cases);
  assert.deepEqual(readGolden("history_files").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
