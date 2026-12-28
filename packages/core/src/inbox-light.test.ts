import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { ClaudeCapWatch } from "./claude-exec.js";
import { etagMatches, etagOf, lightTask, LIGHT_GOAL_CHARS, pageOf, searchGoalIds, SUMMARY_GOAL_CHARS, SUMMARY_TEXT_CHARS, summaryTask } from "./inbox-light.js";
import { taskInboxRoutes } from "./routes/task-inbox.js";
import type { TaskInbox } from "./inbox-runner.js";
import type { KesherServices } from "./services.js";
import type { InboxSummaryDropped, InboxTaskSummary } from "@kesher/shared";

/** A task as big as the real ones: a long goal, a diff, a step log and a report. */
const fat = (i: number) => ({
  id: `t${i}`, title: `Task ${i}`, status: "done", runBy: "claude", branch: `agy/t${i}`, goal: "g".repeat(5000), category: "code",
  diff: "+x\n".repeat(20_000), summary: "s".repeat(4000), researchReport: "r".repeat(30_000), stepLog: Array.from({ length: 40 }, (_, n) => ({ n })),
  decisions: [{ verdict: "allow" }], files: [{ path: "a.ts", added: 1, removed: 0 }], checks: [{ name: "lint", ok: true }], plan: [{ content: "x", status: "completed" }],
});

test("lightTask drops what only the task page shows and cuts the goal", () => {
  const l = lightTask(fat(1) as never) as Record<string, unknown>;
  for (const k of ["diff", "summary", "researchReport", "stepLog", "decisions", "files", "checks"]) assert.equal(l[k], undefined, k);
  assert.equal((l.goal as string).length, LIGHT_GOAL_CHARS);
  assert.equal(l.title, "Task 1");
  assert.ok(l.plan, "plan stays: the card's step meter uses it");
});

test("GET /api/task-inbox is light, tagged, and answers 304 to an unchanged poll", async () => {
  const tasks = Array.from({ length: 60 }, (_, i) => fat(i));
  const inbox = { state: async () => ({ tasks }) } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const light = await app.inject({ method: "GET", url: "/api/task-inbox" });
  const full = await app.inject({ method: "GET", url: "/api/task-inbox?full=1" });
  assert.equal(light.statusCode, 200);
  assert.ok(light.body.length < 120_000, `light list was ${light.body.length} bytes`);
  assert.ok(full.body.length > light.body.length * 20, "the full list is far bigger");
  const etag = String(light.headers.etag);
  assert.match(etag, /^W\/"/);
  // `status=`: only those tasks, whole (no changes-only answer), with the total of what matched.
  const all = light.json() as { tasks: Array<{ status: string }>; rev: string };
  const status = all.tasks[0]!.status;
  const only = (await app.inject({ method: "GET", url: `/api/task-inbox?status=${status}&since=${all.rev}` })).json() as { tasks: Array<{ status: string }>; total: number; delta?: unknown };
  assert.deepEqual([only.tasks.every((t) => t.status === status), only.tasks.length === only.total, only.delta], [true, true, undefined]);
  assert.equal(((await app.inject({ method: "GET", url: "/api/task-inbox?status=no-such" })).json() as { tasks: unknown[] }).tasks.length, 0);
  const again = await app.inject({ method: "GET", url: "/api/task-inbox", headers: { "if-none-match": etag } });
  assert.equal(again.statusCode, 304);
  assert.equal(again.body, "");
  const other = await app.inject({ method: "GET", url: "/api/task-inbox", headers: { "if-none-match": 'W/"nope"' } });
  assert.equal(other.statusCode, 200);
  await app.close();
});

test("etagOf is stable per body and etagMatches reads the header list", () => {
  assert.equal(etagOf("a"), etagOf("a"));
  assert.notEqual(etagOf("a"), etagOf("b"));
  assert.ok(etagMatches(`W/"x", ${etagOf("a")}`, etagOf("a")));
  assert.ok(!etagMatches(undefined, etagOf("a")));
});

/** A fat task with the task page's texts too. */
const page = (i: number) => ({ ...fat(i), acceptance: "a".repeat(3000), outOfScope: "o".repeat(2000), allowedPaths: ["apps/web/src/"], check: "pnpm -s test", note: "n".repeat(900), plan: [{ content: "p".repeat(900), status: "completed" }] });

test("summaryTask keeps what a row shows and cuts the rest", () => {
  const s = summaryTask(page(1) as never) as Record<string, unknown>;
  for (const k of ["diff", "acceptance", "outOfScope", "allowedPaths", "check", "stepLog"]) assert.equal(s[k], undefined, k);
  assert.equal((s.goal as string).length, SUMMARY_GOAL_CHARS);
  assert.equal((s.note as string).length, 200);
  assert.deepEqual(s.plan, [{ content: "", status: "completed" }]);
  assert.equal(s.title, "Task 1");
  assert.equal(s.lite, "summary");
  // A waiting "Run this task?" ask shows the goal: it keeps the light length.
  const asked = summaryTask({ ...page(2), runAsk: { until: 1 } } as never) as Record<string, unknown>;
  assert.equal((asked.goal as string).length, LIGHT_GOAL_CHARS);
});

test("pageOf: no limit is the whole list; a page carries the total; bad values are ignored", () => {
  const list = Array.from({ length: 30 }, (_, i) => i);
  assert.deepEqual(pageOf(list), { items: list, total: 30, paged: false });
  assert.deepEqual(pageOf(list, "10", "5"), { items: [10, 11, 12, 13, 14], total: 30, paged: true });
  assert.equal(pageOf(list, "x", "5000").items.length, 30);
  assert.equal(pageOf(list, "-3", "0").items.length, 1);
});

test("GET /api/task-inbox?fields=summary: smaller, own rev that follows summary fields only, deltas and pages", async () => {
  const tasks = Array.from({ length: 40 }, (_, i) => page(i));
  const inbox = { state: async () => ({ tasks }) } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const get = async (url: string) => (await app.inject({ method: "GET", url })).json() as { tasks: Array<Record<string, unknown>>; rev: string; delta?: unknown; total?: number };
  const light = await app.inject({ method: "GET", url: "/api/task-inbox" });
  const sum = await app.inject({ method: "GET", url: "/api/task-inbox?fields=summary" });
  assert.ok(sum.body.length * 3 < light.body.length, `summary ${sum.body.length} B vs light ${light.body.length} B`);
  const first = sum.json() as { rev: string };
  assert.match(String(sum.headers.etag), /^W\/"s/);
  // A field the summary does not carry changes: same summary rev (nothing to send).
  tasks[3] = { ...tasks[3]!, acceptance: "changed" };
  assert.equal((await get("/api/task-inbox?fields=summary")).rev, first.rev);
  // A summary field changes: a new rev, and `since` brings only that task.
  tasks[3] = { ...tasks[3]!, title: "Renamed" };
  const d = await get(`/api/task-inbox?fields=summary&since=${encodeURIComponent(first.rev)}`);
  assert.notEqual(d.rev, first.rev);
  assert.ok(d.delta);
  assert.deepEqual(d.tasks.map((t) => t.title), ["Renamed"]);
  assert.equal(d.tasks[0]!.lite, "summary");
  // A page: `limit` + `offset`, the total, whole (never a delta).
  const p = await get(`/api/task-inbox?fields=summary&limit=10&offset=35&since=${encodeURIComponent(d.rev)}`);
  assert.equal(p.tasks.length, 5);
  assert.equal(p.total, 40);
  assert.equal(p.delta, undefined);
  // Old clients: the plain list is unchanged (light, `lite: true`).
  assert.equal((light.json() as { tasks: Array<{ lite: unknown }> }).tasks[0]!.lite, true);
  await app.close();
});

test("searchGoalIds matches words in the whole goal, past the summary's 120 characters", () => {
  const tasks = [{ id: "a", goal: `${"x".repeat(300)} Needle haystack` }, { id: "b", goal: "short goal" }, { id: "c" }];
  assert.deepEqual(searchGoalIds(tasks, "needle"), ["a"]);
  assert.deepEqual(searchGoalIds(tasks, "HAYSTACK needle"), ["a"]);
  assert.deepEqual(searchGoalIds(tasks, "needle nothere"), []);
  assert.deepEqual(searchGoalIds(tasks, "n"), [], "one character matches nothing");
  assert.deepEqual(searchGoalIds(tasks, "go", 1), ["b"], "max caps the answer");
});

test("GET /api/task-inbox/search answers only ids, and the summary list stays small", async () => {
  const tasks = [{ ...fat(1), goal: `${"g".repeat(400)} deepword` }, fat(2)];
  const inbox = { state: async () => ({ tasks }) } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const hit = await app.inject({ method: "GET", url: "/api/task-inbox/search?q=deepword" });
  assert.deepEqual(hit.json(), { ids: ["t1"] });
  const list = await app.inject({ method: "GET", url: "/api/task-inbox?fields=summary" });
  assert.ok(!list.body.includes("deepword"), "the summary list does not carry the full goal");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/task-inbox/search" })).json(), { ids: [] });
});

test("summaryTask drops exactly the always-present fields the InboxTaskSummary type marks optional", () => {
  const full = { ...page(3), allowedPaths: ["apps/web/"], forbiddenPaths: [".env"], check: "pnpm -s typecheck" };
  const s: InboxTaskSummary = summaryTask(full as never);
  // Keep this list and the type in step: a field dropped here but required in the type crashes the rows (0.6.588).
  const dropped: InboxSummaryDropped[] = ["allowedPaths", "forbiddenPaths", "check"];
  for (const k of dropped) assert.equal((s as Record<string, unknown>)[k], undefined, k);
  assert.equal(s.id, "t3");
});

test("Claude Code's cap stop notes (the longest they get) come through the summary list whole, so the phone row shows them", () => {
  const notes: string[] = [];
  const tokens = new ClaudeCapWatch({ maxTurns: 80, maxTokens: 2_000_000_000, sameFailureStop: 0 }, []).feed({ kind: "usage", id: "m1", tokens: 2_000_000_000 });
  notes.push(tokens!.note);
  const watch = new ClaudeCapWatch({ maxTurns: 80, maxTokens: 0, sameFailureStop: 10 }, ["x"]);
  let failure: string | undefined;
  for (let i = 0; i < 10; i++) {
    watch.feed({ kind: "step", id: `b${i}`, step: { tool: "Bash", args: { command: `x${"y".repeat(300)}` } } });
    failure = watch.feed({ kind: "toolResult", id: `b${i}`, error: "boom" })?.note ?? failure;
  }
  notes.push(failure!);
  for (const note of notes) {
    assert.ok(note.length <= SUMMARY_TEXT_CHARS, `${note.length} chars: ${note}`);
    const s = summaryTask({ id: "t1", title: "T", status: "failed", note, lastFail: { at: 1, status: "failed", note } } as never) as unknown as { note: string; lastFail: { note: string } };
    assert.equal(s.note, note);
    assert.equal(s.lastFail.note, note);
  }
});
