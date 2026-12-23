/** Golden lines for kesherd's storage and command interfaces (store/api.rs, agent/command_api.rs). Made-up data only. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileHistoryStore, type HistoryItem } from "../../../packages/core/src/history-db.js";
import { decide } from "../../../packages/agent/src/permissions.js";
import type { ShellResult } from "../../../packages/agent/src/shell.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (type: string, ...values: unknown[]) => values.forEach((v) => cases.push({ type, v }));

const items: HistoryItem[] = [
  { kind: "chat", id: "c-1", title: "שלום \"עולם\"", updatedAt: "2026-01-02T03:04:05.000Z", text: "First line\nsecond\tline", meta: { kind: "chat", model: "m/x", n: 3 } },
  { kind: "task", id: "t-1", title: "A task", updatedAt: "2026-01-03T00:00:00.000Z", text: "Do it" },
];
const dir = await mkdtemp(join(tmpdir(), "kesher-golden-"));
const store = new FileHistoryStore(dir);
for (const item of items) await store.put(item);
add("HistoryItem", await store.get("chat", "c-1"), await store.get("task", "t-1"));
add("HistorySummary", ...(await store.list()));
add("HistoryChangesPage", await store.changes({ limit: 1 }));
await store.remove("task", "t-1");
add("HistoryChangesPage", await store.changes({ since: 1 }));
store.close();
await rm(dir, { recursive: true, force: true });

const results: ShellResult[] = [
  { output: "ok\r\n", code: 0, status: "exit code 0" },
  { output: "", code: null, status: "stopped" },
];
add("ShellResult", ...results);

const asks = [
  { mode: "ask", risk: "read", alwaysAllowed: false },
  { mode: "plan", risk: "write", alwaysAllowed: false },
  { mode: "ask", risk: "write", alwaysAllowed: false },
  { mode: "auto-edit", risk: "exec", alwaysAllowed: false, command: "pnpm test" },
  { mode: "auto", risk: "exec", alwaysAllowed: true, command: "git push" },
] as const;
for (const a of asks) cases.push({ fn: "decide", in: a, out: decide(a.mode, a.risk, a.alwaysAllowed, "command" in a ? a.command : undefined) });
writeGolden("store", cases);
