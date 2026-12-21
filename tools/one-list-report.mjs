#!/usr/bin/env node
/* global process, console, URL */
// Read-only "one list" report: WORK_LIST items vs board tasks (see packages/shared/src/one-list-report.ts).
// Usage: node tools/one-list-report.mjs <tasks.json> [WORK_LIST.md]   (tasks.json = array of {id,title,notes,status,category})
// Needs the shared package built (packages/shared/dist) so it can reuse the same function.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseWorkListItems } from "./worklist-items.mjs";

const [tasksFile, listFile] = process.argv.slice(2);
if (!tasksFile) { console.error("usage: node tools/one-list-report.mjs <tasks.json> [WORK_LIST.md]"); process.exit(2); }
const { oneListReport } = await import(new URL("../packages/shared/dist/index.js", import.meta.url).href);
const list = listFile ?? fileURLToPath(new URL("../docs/WORK_LIST.md", import.meta.url));
const r = oneListReport(parseWorkListItems(readFileSync(list, "utf8")), JSON.parse(readFileSync(tasksFile, "utf8")));
console.log(`WORK_LIST items without a task: ${r.itemsWithoutTask.length}`);
for (const i of r.itemsWithoutTask) console.log(`  ${i.id}`);
console.log(`Tasks without a category: ${r.tasksWithoutCategory.length}`);
for (const t of r.tasksWithoutCategory) console.log(`  ${t.id} ${t.title ?? ""}`);
console.log(`Running out of category order: ${r.outOfOrder.length}`);
for (const o of r.outOfOrder) console.log(`  ${o.task.id} (${o.category}) while ${o.waitingCategory} waits`);
process.exitCode = r.itemsWithoutTask.length || r.tasksWithoutCategory.length || r.outOfOrder.length ? 1 : 0;
