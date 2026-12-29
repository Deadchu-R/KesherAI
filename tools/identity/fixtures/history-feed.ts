/**
 * CP8.1 (docs/RUST_TASKS.md): a recording of what the app writes into `history.db` (history-db.ts: `chatHistoryItem`,
 * `taskHistoryItem`, `researchHistoryItem`, `wireHistory`). Made-up data only.
 *
 * Writes `history-feed.jsonl`: one line per item made (`chat`, `task`, `research`), and one (`wire`) with the writes of
 * a backfill, of changes and of the stop. `packages/core/src/history-feed.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/history-feed.ts`.
 *
 * Host calls (what a port of this part must be given): the library's chats and their changes, the task inbox's list and
 * changes, the research folder's reports and their times, the store, and the clock.
 */
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatHistoryItem, researchHistoryItem, taskFingerprint, taskHistoryItem, wireHistory } from "../../../packages/core/src/history-db.js";
import { writeGolden } from "../golden.mjs";

const AT = "2026-05-01T10:00:00.000Z";
const chat = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  title: `Chat ${id}`,
  kind: "chat",
  modelId: "p/m",
  projectId: null,
  createdAt: "2026-05-01T09:00:00.000Z",
  updatedAt: AT,
  messages: [{ role: "system", content: "rules" }, { role: "user", content: "  שלום\n" }, { role: "assistant", content: "   " }, { role: "tool", content: "out" }, { role: "assistant", content: "hi" }],
  ...more,
});
const task = (id: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, goal: "Sort the list", status: "waiting", addedAt: 1_700_000_000_000, ...more });

const cases: unknown[] = [];
for (const c of [chat("a"), chat("b", { title: "", kind: "code", projectId: "p1" }), chat("c", { incognito: true }), chat("d", { test: true }), chat("e", { messages: undefined, modelId: undefined })]) {
  cases.push({ fn: "chat", in: c, out: chatHistoryItem(c as never) ?? null });
}
const tasks = [
  task("t1"),
  task("t2", { acceptance: "In order", summary: "Done", note: "  ", researchReport: "# R\n\ntext", status: "done", kind: "research", startedAt: 1_700_000_100_000, endedAt: 1_700_000_200_000, runBy: "p/m", branch: "b", from: "phone", risk: "low", pushed: true, headSha: "abc", category: "x" }),
  task("t3", { lastFail: { at: 1_700_000_300_000, why: "no" }, goal: "" }),
];
for (const t of tasks) cases.push({ fn: "task", in: t, out: { item: taskHistoryItem(t as never), fingerprint: taskFingerprint(t as never) } });
for (const [name, text] of [["one", "intro\n# The title  \nbody"], ["two", "## not it\n#none"], ["three", "#\n\nOn a later line\n"], ["four", ""]] as const) {
  cases.push({ fn: "research", in: { name, text, at: AT }, out: researchHistoryItem(name, text, AT) });
}

async function wire(): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "history-feed-"));
  const reports = { kept: "# Kept\n", fresh: "# Fresh report\nwords" };
  for (const [name, text] of Object.entries(reports)) {
    await writeFile(join(dir, `${name}.md`), text);
    await utimes(join(dir, `${name}.md`), new Date(AT), new Date(AT));
  }
  await writeFile(join(dir, "other.txt"), "not a report");
  const chats: Record<string, ReturnType<typeof chat> | undefined> = { same: chat("same"), stale: chat("stale"), hidden: chat("hidden", { incognito: true }), fresh: chat("fresh") };
  const have = { chat: { same: AT, stale: "2026-04-01T00:00:00.000Z" }, research: { kept: AT } } as Record<string, Record<string, string>>;
  let writes: unknown[] = [];
  const store = {
    backend: "sqlite",
    put: async (item: unknown) => void writes.push(["put", item]),
    remove: async (kind: string, id: string) => void writes.push(["remove", kind, id]),
    stamps: async (kind: string) => new Map(Object.entries(have[kind] ?? {})),
  };
  let changed: (c: { kind: string; id: string; deleted: boolean }) => void = () => undefined;
  let inbox: () => void = () => undefined;
  let list = [tasks[0]!, tasks[1]!];
  const wiring = wireHistory(store as never, {
    library: {
      onChange: (l) => ((changed = l as never), () => undefined),
      items: () => [...["same", "stale", "hidden", "fresh", "gone"].map((id) => ({ kind: "conversations" as const, id, updatedAt: AT })), { kind: "projects" as const, id: "p1", updatedAt: AT }],
      getConversation: async (id) => chats[id] as never,
    },
    inbox: { onChange: (l) => ((inbox = l), () => undefined), list: async () => list as never },
    researchDir: async () => dir,
    chatDelayMs: 60_000,
  });
  const steps: unknown[] = [];
  const step = (why: string) => {
    steps.push({ why, writes: JSON.parse(JSON.stringify(writes)) as unknown });
    writes = [];
  };
  await wiring.backfill();
  step("backfill");
  chats.fresh = chat("fresh", { title: "Renamed" });
  changed({ kind: "conversations", id: "fresh", deleted: false });
  changed({ kind: "conversations", id: "stale", deleted: false });
  changed({ kind: "projects", id: "p1", deleted: false });
  step("saves are gathered");
  chats.stale = undefined;
  changed({ kind: "conversations", id: "stale", deleted: true });
  step("a deleted chat goes at once");
  list = [tasks[0]!, { ...tasks[1]!, note: "new note" }, tasks[2]!];
  inbox();
  await wiring.stop();
  step("stopped");
  await rm(dir, { recursive: true, force: true });
  return { fn: "wire", in: { chats: ["same", "stale", "hidden", "fresh", "gone"], at: AT, reports }, out: steps };
}
cases.push(await wire());
writeGolden("history-feed", cases);
