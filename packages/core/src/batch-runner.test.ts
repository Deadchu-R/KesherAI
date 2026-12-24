import { test } from "node:test";
import assert from "node:assert/strict";
import type { BatchPoll, BatchProvider, BatchRequest } from "@kesher/providers";
import type { InboxTaskView } from "@kesher/shared";
import { BATCH_GIVE_UP_MS, BATCH_POLL_MS, BATCH_SEND_GIVE_UP_MS, BatchRunner, batchProvidersFrom, cleanBatchSaved, type BatchSaved } from "./batch-runner.js";

const task = (id: string, over: Partial<InboxTaskView> = {}): InboxTaskView =>
  ({ id, title: `Research ${id}`, goal: "Compare queue libraries", kind: "research", status: "waiting", runBy: "ghostcli", executor: "auto", risk: "low", from: "claude", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 1, branch: "", ...over }) as InboxTaskView;

/** A fake provider: records submits, answers polls from a queue. */
function fakeProvider(name: string, polls: BatchPoll[]): BatchProvider & { sent: BatchRequest[][]; cancelled: string[] } {
  const sent: BatchRequest[][] = [];
  const cancelled: string[] = [];
  return {
    provider: name,
    sent,
    cancelled,
    async submit(items) {
      sent.push([...items]);
      return `${name}-b${sent.length}`;
    },
    async poll() {
      return polls.shift() ?? { state: "running" };
    },
    async cancel(id) {
      cancelled.push(id);
    },
  };
}

function setup(o: { tasks: InboxTaskView[]; providers: Record<string, BatchProvider>; enabled?: boolean; leaks?: (t: string) => boolean; saved?: BatchSaved }) {
  let now = 1_000_000;
  const saved = o.saved ?? cleanBatchSaved(undefined);
  const finished: Array<{ id: string; text: string; model: string }> = [];
  let saves = 0;
  const r = new BatchRunner({
    enabled: () => o.enabled ?? true,
    window: () => undefined,
    provider: (n) => o.providers[n],
    tasks: () => o.tasks,
    saved: () => saved,
    question: (t) => `${t.title}\n\n${t.goal}`,
    leaks: o.leaks ?? (() => false),
    finish: async (t, text, model) => {
      finished.push({ id: t.id, text, model });
      Object.assign(t, { status: "done" });
    },
    save: async () => {
      saves++;
    },
    hold: async (decide) => decide(),
    now: () => now,
  });
  return { r, saved, finished, saves: () => saves, tick: (ms = 0) => ((now += ms), r.tick()) };
}

test("batch runner: off by default sends nothing", async () => {
  const p = fakeProvider("anthropic", []);
  const s = setup({ tasks: [task("r-1")], providers: { anthropic: p }, enabled: false });
  await s.tick();
  assert.equal(p.sent.length, 0);
});

test("batch runner: sends eligible research, never sensitive, urgent, code or only-this tasks", async () => {
  const p = fakeProvider("anthropic", []);
  const tasks = [
    task("r-1"),
    task("r-2", { sensitivity: { level: "sensitive", reasons: ["word: password"] } }),
    task("r-3", { priority: "high" }),
    task("r-4", { kind: "code" }),
    task("r-5", { onlyThis: true }),
    task("r-6", { goal: "private: my phone number" }),
    task("r-7", { status: "running" }),
    task("r-8", { status: "queued", runBy: "opus" }),
  ];
  const s = setup({ tasks, providers: { anthropic: p }, leaks: (t) => t.includes("private") });
  assert.equal(await s.tick(), true);
  assert.deepEqual(p.sent[0]!.map((x) => x.id), ["r-1", "r-8"]);
  assert.equal(tasks[0]!.status, "waiting-batch");
  assert.equal(tasks[1]!.status, "waiting");
  assert.equal(s.saved.open.length, 1);
  assert.deepEqual(s.saved.open[0]!.was, { "r-1": "waiting", "r-8": "queued" });
  assert.deepEqual(s.r.view(), { open: 1, tasks: 2, batchTokens: 0, batchSavedUsd: 0 });
});

test("batch runner: a gemini task goes to gemini; with no key for any provider nothing is sent", async () => {
  const g = fakeProvider("gemini", []);
  const s = setup({ tasks: [task("r-1", { runBy: "gemini" })], providers: { gemini: g } });
  await s.tick();
  assert.equal(g.sent.length, 1);
  const none = setup({ tasks: [task("r-2")], providers: {} });
  assert.equal(await none.tick(), false);
});

test("batch runner: collects answers, fails items with the reason, counts tokens and the saving", async () => {
  const p = fakeProvider("anthropic", [
    { state: "running" },
    { state: "ended", results: [{ id: "r-1", ok: true, text: "Report", inputTokens: 1_000_000, outputTokens: 0 }, { id: "r-2", ok: false, error: "too long" }] },
  ]);
  const tasks = [task("r-1"), task("r-2")];
  const s = setup({ tasks, providers: { anthropic: p } });
  await s.tick();
  await s.tick(BATCH_POLL_MS);
  assert.equal(tasks[0]!.status, "waiting-batch");
  await s.tick(BATCH_POLL_MS - 1);
  assert.equal(tasks[0]!.status, "waiting-batch", "not polled again before the interval");
  await s.tick(10);
  assert.equal(s.finished[0]!.id, "r-1");
  assert.match(s.finished[0]!.text, /^Report\n\n_\(Answered through the anthropic Batch API/);
  assert.equal(tasks[1]!.status, "failed");
  assert.equal(tasks[1]!.note, "Batch API (anthropic): too long");
  assert.deepEqual(s.r.view(), { open: 0, tasks: 0, batchTokens: 1_000_000, batchSavedUsd: 1.5 });
});

test("batch runner: a failed batch fails its tasks; a submit error waits an hour", async () => {
  const p = fakeProvider("anthropic", [{ state: "failed", error: "billing required" }]);
  const tasks = [task("r-1")];
  const s = setup({ tasks, providers: { anthropic: p } });
  await s.tick();
  await s.tick(BATCH_POLL_MS);
  assert.equal(tasks[0]!.status, "failed");
  assert.match(tasks[0]!.note ?? "", /billing required/);

  const bad: BatchProvider = { ...fakeProvider("anthropic", []), submit: async () => { throw new Error("Anthropic batch submit → 401: invalid key"); } };
  const t2 = [task("r-2")];
  const s2 = setup({ tasks: t2, providers: { anthropic: bad } });
  await s2.tick();
  assert.equal(t2[0]!.status, "waiting");
  assert.match(s2.saved.lastError ?? "", /401/);
  assert.ok((s2.saved.retryAt ?? 0) > 1_000_000);
});

test("batch runner: resumes from the saved state after a restart; a stuck batch is cancelled and its tasks go back", async () => {
  const saved = cleanBatchSaved({ open: [{ provider: "anthropic", id: "b9", taskIds: ["r-1"], model: "m", at: 1_000_000, was: { "r-1": "queued" } }], batchTokens: 5, batchSavedUsd: 0.1 });
  const p = fakeProvider("anthropic", [{ state: "running" }]);
  const tasks = [task("r-1", { status: "waiting-batch", runBy: "opus" })];
  const s = setup({ tasks, providers: { anthropic: p }, enabled: false, saved });
  await s.tick(BATCH_GIVE_UP_MS + 1);
  assert.deepEqual(p.cancelled, ["b9"]);
  assert.equal(tasks[0]!.status, "queued");
  assert.equal(s.saved.open.length, 0);
});

test("batch runner: a send cut off before its id goes back to waiting, only after a while", async () => {
  const saved = cleanBatchSaved({ open: [{ provider: "anthropic", id: "sending-x", sending: true, taskIds: ["r-1"], model: "m", at: 1_000_000, was: { "r-1": "queued" } }] });
  const tasks = [task("r-1", { status: "waiting-batch", runBy: "opus" })];
  const p = fakeProvider("anthropic", [{ state: "failed", error: "a made-up id must not be polled" }]);
  const s = setup({ tasks, providers: { anthropic: p }, saved, enabled: false });
  await s.tick(BATCH_POLL_MS);
  assert.equal(tasks[0]!.status, "waiting-batch");
  await s.tick(BATCH_SEND_GIVE_UP_MS);
  assert.equal(tasks[0]!.status, "queued");
  assert.equal(s.saved.open.length, 0);
});

test("batch runner: gemini answers without a key map back by place; a lost batch puts the task back", async () => {
  const g = fakeProvider("gemini", [{ state: "ended", results: [{ id: "#0", ok: true, text: "A" }] }]);
  const tasks = [task("r-1", { runBy: "gemini" }), task("r-2", { status: "waiting-batch" })];
  const s = setup({ tasks, providers: { gemini: g } });
  await s.tick();
  assert.equal(tasks[1]!.status, "waiting", "no open batch holds it");
  await s.tick(BATCH_POLL_MS);
  assert.equal(s.finished[0]!.id, "r-1");
  assert.equal(s.finished[0]!.model, "gemini-2.5-flash");
});

test("batch runner: the saved state is cleaned", () => {
  assert.deepEqual(cleanBatchSaved({ open: [{ id: 1 }], batchTokens: -3, batchSavedUsd: "x" }), { open: [], batchTokens: 0, batchSavedUsd: 0 });
});

test("batch providers: only official connections with a key; the key is read per request", async () => {
  const conns = [
    { id: "anthropic", type: "anthropic", apiKey: "k1" },
    { id: "gemini", type: "openai-compatible", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: "" },
    { id: "relay", type: "anthropic", baseUrl: "https://relay.example/v1", apiKey: "k3" },
  ];
  const headers: string[] = [];
  const get = batchProvidersFrom(() => conns, async (_url, init) => {
    headers.push(init.headers["x-api-key"] ?? "");
    return { ok: true, status: 200, text: async () => JSON.stringify({ id: "b1" }) };
  });
  assert.equal(get("gemini"), undefined, "no key");
  const a = get("anthropic")!;
  assert.equal(a.provider, "anthropic");
  conns[0]!.apiKey = "k2";
  await a.submit([{ id: "r-1", model: "m", prompt: "p" }]);
  assert.deepEqual(headers, ["k2"]);
  conns[1]!.apiKey = "g";
  assert.equal(get("gemini")!.provider, "gemini");
  assert.equal(batchProvidersFrom(() => [conns[2]!])("anthropic"), undefined, "a relay gets no batch");
});
