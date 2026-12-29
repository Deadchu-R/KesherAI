/** The cases agent_activity.rs replays. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanAgentPath } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { AgentActivity, helperSnapshot, inboxRunId, inboxSnapshot, type ActivityBatch, type RunSnapshot } from "./agent-activity.js";

type Op = Record<string, unknown> & { op: string };

async function run(ops: Op[]): Promise<unknown> {
  let now = 1_000_000;
  const opt = { enabled: true, names: false };
  let sent: ActivityBatch[] = [];
  const a = new AgentActivity({ send: (b) => sent.push(...b), enabled: () => opt.enabled, fileNames: () => opt.names, now: () => now, manual: true });
  const steps = [];
  for (const o of ops) {
    sent = [];
    now += (o.wait as number) ?? 0;
    if (o.enabled !== undefined) opt.enabled = o.enabled as boolean;
    if (o.names !== undefined) opt.names = o.names as boolean;
    let value: unknown = null;
    if (o.op === "observe") a.observe(o.snap as RunSnapshot, o.stop ? async () => { if (o.stop === "throw") throw new Error("x"); return true; } : undefined);
    else if (o.op === "relabel") a.relabel(o.snap as RunSnapshot);
    else if (o.op === "flush") a.flush();
    else if (o.op === "beat") a.beat();
    else if (o.op === "slow") a.slowDown();
    else if (o.op === "cancel") value = await a.cancel(o.id as string);
    else value = a.has(o.id as string);
    steps.push({ ...o, now, value, sent: JSON.parse(JSON.stringify(sent)) as unknown });
  }
  return { fn: "activity", steps };
}

const snap = (over: Record<string, unknown> = {}) => ({ runId: "h-1", source: "chat-helper", title: "Look into the login bug", state: "running", step: 0, startedAt: 1, ...over });
const see = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Op => ({ op: "observe", snap: snap(over), ...extra });
const flush: Op = { op: "flush" };

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const files = [{ path: "/home/someone/proj/src/a.ts", op: "read" }, { path: "src\\b.ts", op: "edit" }, { path: "../x", op: "edit" }, { path: "C:\\Users\\someone\\c.txt", op: "create" }, { path: "~/d", op: "delete" }, { path: " ", op: "read" }, { path: "src/b.ts", op: "edit" }];
  const waiting = { reason: "approval", requestId: "r1", conversationId: "c1", summary: "Approve write_file?" };
  out.push(await run([
    see({ model: "small" }, { stop: true }), see({ step: 1, label: "read_file", of: 8 }, { wait: 1500 }), see({ step: 2, label: "grep", of: 8 }, { wait: 100 }), see({ step: 3, label: "x".repeat(100) }, { wait: 2000 }),
    see({ step: 3, tokensIn: 5, tokensOut: 2 }), see({ step: 3, tokensIn: 9, tokensOut: 4 }), flush, { op: "beat", wait: 1000 }, { op: "beat", wait: 25_000 }, { op: "cancel", id: "h-1" }, { op: "cancel", id: "no" },
    see({ step: 4, state: "waiting", waiting }), see({ step: 4, state: "waiting", waiting: { ...waiting, requestId: "r2" } }), flush, see({ step: 4, state: "waiting" }), see({ step: 4, name: "Login hunt", note: "n".repeat(600), labelAt: 7 }), flush,
    see({ step: 5, state: "done", endedAt: 9, branch: "work/x", link: "#/c/1" }), flush, { op: "has", id: "h-1" }, see({ step: 5, state: "done" }), flush,
  ]));
  out.push(await run([
    see({ files }), flush, see({ files }, { names: true }), see({ files: [...files, ...Array.from({ length: 8 }, (_, i) => ({ path: `lib/f${i}.ts`, op: "edit" }))] }), flush,
    see({ state: "failed", failReason: "Took too long", endedAt: 3 }), flush,
    { op: "relabel", snap: snap({ state: "done", name: "Old one", endedAt: 4, files: [1, 2] }) }, { op: "relabel", snap: snap({ runId: "h-2", state: "queued", title: "t".repeat(200) }) }, flush,
    see({ runId: "h-3", state: "cancelled" }), see({ runId: "h-3" }), flush, see({ runId: "h-4" }, { stop: "throw" }), { op: "cancel", id: "h-4" }, see({ runId: "h-4", state: "cancelled" }, { stop: false }), flush,
    see({ runId: "h-5" }), see({}, { enabled: false }), flush, { op: "beat", enabled: false }, { op: "relabel", snap: snap() }, see({ runId: "h-5", step: 1 }, { enabled: true }), flush, { op: "slow" },
  ]));
  const many: Op[] = [see()];
  for (let i = 1; i <= 30; i++) many.push(see({ step: i, label: `t${i}` }, { wait: 1001 }));
  out.push(await run([...many, flush, flush, flush]));

  const base = { id: "h-9", chatId: "c9", title: "look", kind: "lookup", state: "running", step: 2, maxSteps: 8, queuedAt: 10, steps: ["read_file: src/a.ts", "edit_file: src/b.ts ", "write_file:", "delete_file", "grep: x", "bad tool name!: y"], model: "m" };
  const helpers = [
    base, { ...base, state: "waiting", steps: [] }, { ...base, state: "asking", approval: { requestId: "q", chatId: "c", tool: "write_file" } }, { ...base, state: "asking", runAsk: { requestId: "p" } }, { ...base, state: "asking", waitReason: "w".repeat(300) }, { ...base, state: "asking" },
    { ...base, state: "failed", error: "Took longer than 5 minutes" }, { ...base, state: "failed" }, { ...base, state: "stopped", startedAt: 20, endedAt: 30, kind: "external", name: "N", note: "", labelAt: 4 }, { ...base, state: "done" },
  ];
  for (const r of helpers) out.push({ fn: "helper", run: r, value: helperSnapshot(r as never, "inbox-asks") });
  const task = { id: "r-2026 1/😀x", title: "Do it", runBy: "antigravity", status: "waiting", files: [{ path: "a" }], branch: "work/a", decisions: [{ what: "edit src/a.ts" }] };
  const tasks = [
    [task], [task, { requestId: "q" }], [{ ...task, status: "needs-approval", pending: { requestId: "z" } }], [{ ...task, status: "needs-approval", runBy: "opencode" }], [{ ...task, status: "deferred-quota", decisions: undefined, runBy: "ghostcli" }],
    [{ ...task, status: "done", steps: 7, modelUsed: "gm", startedAt: 5, endedAt: 9, runBy: "claude" }], [{ ...task, status: "partial", runBy: "codex", files: undefined, decisions: [{ what: " spaced" }] }], [{ ...task, status: "failed", runBy: "gemini-code" }],
    [{ ...task, status: "skipped" }], [{ ...task, status: "running", decisions: [] }], [{ ...task, runBy: "gemini" }],
  ] as Array<[Record<string, unknown>, Record<string, unknown>?]>;
  for (const [t, ask] of tasks) out.push({ fn: "inbox", task: t, ...(ask ? { ask } : {}), value: inboxSnapshot(t as never, ask as never, "inbox-asks") ?? null });
  for (const id of ["a b", "x".repeat(80), "תקן-1", "😀"]) out.push({ fn: "id", id, value: inboxRunId(id) });
  for (const p of ["/a", "/a/b/c/d/e", "a/../b", "D:/x/y/z/w.txt", "D:rel", "~x/y", "a\u0001b", `${"p/".repeat(100)}end`, "\t src/ok.ts ", "/", "~"]) out.push({ fn: "path", path: p, value: cleanAgentPath(p) ?? null });
  return out;
}

test("agent activity Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("agent_activity", c);
  assert.deepEqual(readGolden("agent_activity").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
