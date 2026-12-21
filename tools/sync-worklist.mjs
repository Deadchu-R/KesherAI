#!/usr/bin/env node
/* global process, console, URL */
// "One list" sync, board -> WORK_LIST (see packages/shared/src/one-list-sync.ts): marks the items whose tasks ended done.
// Usage: node tools/sync-worklist.mjs <tasks.json> [--write] [--release 0.6.NN] [--list WORK_LIST.md]
// tasks.json = the board's tasks ({id,status,goal,note,merged}), as an array or {tasks:[…]} (GET /api/task-inbox).
// Without --write it only says what would change. Needs the shared package built (packages/shared/dist).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: "boolean" }, release: { type: "string" }, list: { type: "string" } } });
const [tasksFile] = positionals;
if (!tasksFile || (values.release && !/^\d+\.\d+\.\d+$/.test(values.release))) {
  console.error("usage: node tools/sync-worklist.mjs <tasks.json> [--write] [--release 0.6.NN] [--list WORK_LIST.md]");
  process.exit(2);
}
const { markWorkList } = await import(new URL("../packages/shared/dist/index.js", import.meta.url).href);
const list = values.list ?? fileURLToPath(new URL("../docs/WORK_LIST.md", import.meta.url));
const data = JSON.parse(readFileSync(tasksFile, "utf8"));
const now = new Date();
const date = `${String(now.getDate()).padStart(2, "0")}.${String(now.getMonth() + 1).padStart(2, "0")}`;
const { text, marks } = markWorkList(readFileSync(list, "utf8"), Array.isArray(data) ? data : (data.tasks ?? []), { date, release: values.release });
for (const m of marks) console.log(`line ${m.line + 1} ${m.to} ${m.itemId} (${m.taskIds.join(", ")})`);
console.log(`${marks.length} item(s) ${values.write ? "marked" : "would be marked (use --write)"}`);
if (values.write && marks.length) writeFileSync(list, text);
