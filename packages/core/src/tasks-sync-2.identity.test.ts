/**
 * R201: scrubText, agentSyncId, agentBody and TasksSync of tasks-sync.ts, recorded for
 * apps/kesherd/crates/kesher-core/tests/tasks_sync_2.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again. The Drive
 * engine is made up (`DriveSync.create` is replaced); only the account key goes through a small made-up Drive.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DriveError, DriveSync, parseWorkList, type DriveStore } from "@kesher/shared";
import { agentBody, agentSyncId, scrubText, TasksSync, type TasksSyncDeps } from "./tasks-sync.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Rec = { head: { kind: string; id: string; writer: string; deleted: boolean }; body: unknown };
const HOME = "/home/someone";
const WORK = "# Work\n\n## Open\n- ⬜ A made-up item in /home/someone/x. More text.\n- ✅ A finished one.\n";

const run = (runId: string, state: string, more: object = {}) => ({ runId, source: "chat", title: `Run ${runId} in ${HOME}/p`, state, files: [], startedAt: 1_800_000_000_000, ...more });

const TASKS = [
  { id: "task-0001", status: "running", from: "claude", runBy: "claude", title: `Fix /home/other/a שלום`, goal: `See C:\\Users\\Someone\\x and ${HOME}/y`, startedAt: 1_800_000_000_000, risk: "low" },
  { id: "t2", status: "waiting", from: "device", runBy: "antigravity", title: "Second", goal: "", note: "waiting on D:/Users/name/z", branch: "b", modelUsed: "m".repeat(100) },
  { id: "old-task-1", status: "done", from: "hub", runBy: "kesher", title: "Old", goal: "old", endedAt: 1 },
  ...["queued", "deferred-quota", "needs-approval", "done", "partial", "failed", "declined", "skipped"].map((status, i) => ({ id: `state-task-${i}`, status, from: i % 2 ? "self-work" : "roee", runBy: "claude", title: status, goal: status, summary: i ? "done it" : "", endedAt: 1_800_000_000_000 })),
];

const RECORDS: Rec[] = [
  { head: { kind: "task", id: "phone-task-1", writer: "phone-1", deleted: false }, body: { type: "task", title: "From phone", spec: "Do", executor: "claude", origin: "phone" } },
  { head: { kind: "task", id: "page-task-2", writer: "page-1", deleted: false }, body: { type: "task", title: "For another", spec: "Do", origin: "page", target: "pc-other" } },
  { head: { kind: "task", id: "page-task-3", writer: "page-1", deleted: false }, body: { type: "task", title: "Running", spec: "Do", origin: "page" } },
  { head: { kind: "run", id: "page-task-3", writer: "page-1", deleted: false }, body: { type: "run", state: "running" } },
  { head: { kind: "task", id: "gone-task-4", writer: "page-1", deleted: true }, body: null },
];

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const add = (op: string, input: unknown, result: unknown) => out.push({ op, in: input, out: result ?? null });
  for (const [text, home] of [
    ["", HOME],
    [`${HOME}/a and ${HOME}\\b`, HOME],
    ["c:\\users\\Name\\f \\Users\\x /Users/y/z /home/w 'q'", ""],
    ["C:\\Users\\שם משפחה\\a C:/Users/a\"b xC:\\Users\\kept", "C:\\Users\\Me"],
    ["/ab and /home//x", "/ab"],
  ] as const)
    add("scrub", [text, home], scrubText(text, home));
  for (const id of ["", "r1", "ריצה"]) add("agentId", id, agentSyncId(id));
  for (const [snap, summary] of [
    [run("a", "running"), undefined],
    [run("b", "done", { model: "m".repeat(90), step: 3, endedAt: 1_800_000_100_000, branch: "x", name: `n ${HOME}`, note: "note" }), undefined],
    [run("c", "failed", { failReason: "why", step: 0, model: "" }), "s".repeat(600)],
    [run("d", "failed", { failReason: "why", branch: "x" }), ""],
  ] as const)
    add("agentBody", [snap, summary ?? null], agentBody(snap as never, summary, HOME));
  add("tasks", null, TASKS);
  add("records", null, RECORDS);
  add("work", null, parseWorkList(WORK));

  const dir = await mkdtemp(join(tmpdir(), "kesher-ts2-"));
  const file = join(dir, "tasks-sync.json");
  let now = 1_800_000_000_000;
  const events: unknown[] = [];
  const records: Rec[] = structuredClone(RECORDS);
  const outbox: unknown[] = [];
  const plan: { pull?: Error; flush?: Error; pending: number; enabled: boolean; work: boolean; scope: boolean } = { pending: 0, enabled: true, work: true, scope: true };
  const engine = {
    records: () => structuredClone(records),
    pull: async () => {
      if (plan.pull) throw plan.pull;
    },
    write: async (kind: string, id: string, body: unknown) => {
      events.push({ write: [kind, id, body] });
      const at = records.findIndex((r) => r.head.kind === kind && r.head.id === id);
      const rec = { head: { kind, id, writer: "pc-made", deleted: body === null }, body };
      if (at < 0) records.push(rec);
      else records[at] = rec;
      outbox.push(id);
    },
    flush: async () => ({ sent: outbox.splice(0).length, ...(plan.flush ? { error: plan.flush } : {}) }),
    get compactPending() {
      return plan.pending;
    },
    compact: async (max: number) => void events.push({ compact: max }),
    get state() {
      return { outbox: [...outbox], records: {} };
    },
  };
  const creating = mock.method(DriveSync, "create", async () => engine as never);
  const keys = new Map<string, { name: string; content: string }>();
  const drive = {
    list: async (_t?: string, prefix = "") => ({ files: [...keys].filter(([, f]) => f.name.startsWith(prefix)).map(([id, f]) => ({ id, name: f.name, createdAt: 1 })) }),
    create: async (name: string, content: string) => {
      keys.set("k1", { name, content });
      return { id: "k1", name, createdAt: 1 };
    },
    read: async (id: string) => keys.get(id)!.content,
    delete: async () => undefined,
  } as unknown as DriveStore;
  const deps: TasksSyncDeps = {
    settings: () => ({ enabled: plan.enabled, workList: plan.work }),
    setEnabled: async (on) => void (plan.enabled = on),
    setWorkList: async (on) => void (plan.work = on),
    google: { connected: true, has: () => plan.scope, accessToken: async () => "made-up" } as TasksSyncDeps["google"],
    inbox: { list: async () => structuredClone(TASKS) as never, fromDrive: async (t) => (events.push({ fromDrive: t }), true), onChange: () => () => undefined, workList: async () => WORK },
    file,
    drive: () => drive,
    log: (line) => events.push({ log: line }),
    now: () => now,
    home: HOME,
    onWrote: () => events.push({ wrote: true }),
  };
  const sync = new TasksSync(deps);
  const step = async (name: string, act: () => unknown) => {
    const result = await act();
    add("step", name, { result: result ?? null, events: events.splice(0) });
  };
  try {
    await writeFile(file, JSON.stringify({ writer: "pc-made", kept: 1 }));
    await step("status", () => sync.status());
    await step("first", () => sync.syncNow());
    now += 60_000;
    await step("again", () => sync.syncNow());
    await step("observe", () => {
      sync.observeAgent(run("a", "running") as never);
      sync.observeAgent(run("z", "done") as never);
    });
    await step("agent", () => sync.syncNow());
    now += 60_000;
    await step("changed", () => sync.observeAgent(run("a", "running", { step: 2 }) as never));
    await step("tooSoon", () => sync.syncNow());
    await step("ended", () => sync.observeAgent(run("a", "done", { step: 2 }) as never, "All good"));
    await step("sendEnded", () => sync.syncNow());
    await step("inboxId", () => sync.inboxIdOf("phone-task-1"));
    plan.pending = 3;
    await step("backlog", () => sync.syncNow());
    plan.pending = 0;
    plan.flush = new Error("flush failed: access_token=abcdef123");
    await step("flushFails", () => sync.syncNow());
    plan.flush = undefined;
    plan.pull = new DriveError(403, "insufficientPermissions");
    await step("noScope", () => sync.syncNow());
    plan.pull = new Error("invalid_grant: Bearer abcdefgh");
    await step("signedOut", () => sync.syncNow());
    plan.pull = undefined;
    now += 7 * 3600_000;
    await step("recovered", () => sync.syncNow());
    await step("hideList", async () => {
      await sync.setWorkList(false);
      return sync.syncNow();
    });
    plan.scope = false;
    await step("noPermission", () => sync.syncNow());
    plan.scope = true;
    await step("off", () => sync.setEnabled(false));
    add("file", null, await readFile(file, "utf8"));
  } finally {
    creating.mock.restore();
    await rm(dir, { recursive: true, force: true });
  }
  return out;
}

test("tasks-sync.ts part 2 gives what was recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tasks_sync_2", now);
  assert.deepEqual(readGolden("tasks_sync_2").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
