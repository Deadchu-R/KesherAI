import assert from "node:assert/strict";
import test from "node:test";
import {
  anthropicBatchAdapter,
  BatchRunner,
  BatchStore,
  customIdFor,
  openAiBatchAdapter,
  type BatchAdapter,
} from "./provider-batch.js";

type Route = (url: string, init: RequestInit | undefined) => Response | undefined;

/** A fake fetch: the first route that answers wins; every call is recorded. */
function fakeFetch(routes: Route[]): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    for (const route of routes) {
      const res = route(url, init);
      if (res) return res;
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const lines = (rows: unknown[]) => new Response(rows.map((r) => JSON.stringify(r)).join("\n"), { status: 200 });

test("custom ids are provider-safe and unique within a batch", () => {
  assert.equal(customIdFor("r-2026/12:19", 0), "r-2026_12_19-0");
  assert.match(customIdFor("x".repeat(100), 3), /^[A-Za-z0-9_-]{1,64}$/);
  assert.notEqual(customIdFor("a b", 0), customIdFor("a_b", 1));
});

test("anthropic: submit, poll while running, then rehydrate results onto task ids", async () => {
  let ended = false;
  let sent: { requests: { custom_id: string; params: unknown }[] } | undefined;
  const { fetch, calls } = fakeFetch([
    (url, init) => {
      if (url.endsWith("/v1/messages/batches") && init?.method === "POST") {
        sent = JSON.parse(String(init.body)) as typeof sent;
        return jsonRes({ id: "msgbatch_1", processing_status: "in_progress" });
      }
    },
    (url) =>
      url.endsWith("/v1/messages/batches/msgbatch_1")
        ? jsonRes({
            id: "msgbatch_1",
            processing_status: ended ? "ended" : "in_progress",
            results_url: "https://fake/results/msgbatch_1",
          })
        : undefined,
    (url) =>
      url === "https://fake/results/msgbatch_1" && sent
        ? lines([
            // Out of order on purpose: rehydration goes by custom_id, not position.
            { custom_id: sent.requests[1]!.custom_id, result: { type: "errored", error: { type: "overloaded" } } },
            { custom_id: sent.requests[0]!.custom_id, result: { type: "succeeded", message: { content: "A" } } },
            { custom_id: sent.requests[2]!.custom_id, result: { type: "expired" } },
          ])
        : undefined,
  ]);
  const store = new BatchStore(":memory:");
  const runner = new BatchRunner(store, { anthropic: anthropicBatchAdapter({ apiKey: "test", fetch }) }, () => 1_000);
  const job = await runner.submit("anthropic", [
    { taskId: "task-a", request: { model: "m", messages: [] } },
    { taskId: "task-b", request: { model: "m", messages: [] } },
    { taskId: "task-c", request: { model: "m", messages: [] } },
  ]);
  assert.equal(job.status, "in_progress");
  assert.equal(job.remoteId, "msgbatch_1");
  assert.equal(sent?.requests.length, 3);

  const running = await runner.poll(job.id);
  assert.equal(running.job.status, "in_progress");
  assert.ok(running.results.every((r) => r.state === "pending"));

  ended = true;
  const done = await runner.poll(job.id);
  assert.equal(done.job.status, "ended");
  assert.deepEqual(runner.resultsForTask("task-a").map((r) => [r.state, r.result]), [["succeeded", { content: "A" }]]);
  assert.equal(runner.resultsForTask("task-b")[0]!.state, "errored");
  assert.equal(runner.resultsForTask("task-c")[0]!.state, "expired");

  // An ended job is not fetched again.
  const before = calls.length;
  await runner.poll(job.id);
  assert.equal(calls.length, before);
});

test("openai: file upload, batch create, completed + expired lines land on the right tasks", async () => {
  const { fetch } = fakeFetch([
    (url, init) => {
      if (url.endsWith("/v1/files") && init?.method === "POST") {
        const form = init.body as FormData;
        assert.equal(form.get("purpose"), "batch");
        assert.ok(form.get("file"));
        return jsonRes({ id: "file-in" });
      }
    },
    (url, init) => {
      if (url.endsWith("/v1/batches") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { input_file_id: string; completion_window: string };
        assert.equal(body.input_file_id, "file-in");
        assert.equal(body.completion_window, "24h");
        return jsonRes({ id: "batch_1", status: "validating" });
      }
    },
    (url) =>
      url.endsWith("/v1/batches/batch_1")
        ? jsonRes({ id: "batch_1", status: "expired", output_file_id: "file-out", error_file_id: "file-err" })
        : undefined,
    (url) =>
      url.endsWith("/v1/files/file-out/content")
        ? lines([{ custom_id: "t2-1", response: { status_code: 200, body: { choices: ["two"] } }, error: null }])
        : undefined,
    (url) =>
      url.endsWith("/v1/files/file-err/content")
        ? lines([{ custom_id: "t1-0", response: null, error: { code: "batch_expired", message: "expired" } }])
        : undefined,
  ]);
  const runner = new BatchRunner(new BatchStore(":memory:"), {
    openai: openAiBatchAdapter({ apiKey: "test", fetch }),
  });
  const job = await runner.submit("openai", [
    { taskId: "t1", request: { model: "m", messages: [] } },
    { taskId: "t2", request: { model: "m", messages: [] } },
  ]);
  const done = await runner.poll(job.id);
  assert.equal(done.job.status, "ended");
  assert.deepEqual(runner.resultsForTask("t2").map((r) => [r.customId, r.state, r.result]), [
    ["t2-1", "succeeded", { choices: ["two"] }],
  ]);
  assert.equal(runner.resultsForTask("t1")[0]!.state, "expired");
});

test("a job past its deadline is cancelled, its items expire, and they can be resubmitted", async () => {
  let at = 0;
  let creates = 0;
  const cancelled: string[] = [];
  const adapter: BatchAdapter = {
    create: () => Promise.resolve(`remote-${++creates}`),
    status: () => Promise.resolve("running"),
    results: () => Promise.reject(new Error("not ended")),
    cancel: (id) => {
      cancelled.push(id);
      return Promise.reject(new Error("cancel failed too")); // still expires safely
    },
  };
  const store = new BatchStore(":memory:");
  const runner = new BatchRunner(store, { anthropic: adapter }, () => at, 100);
  const job = await runner.submit("anthropic", [{ taskId: "slow", request: { q: 1 } }]);
  at = 50;
  assert.equal((await runner.poll(job.id)).job.status, "in_progress");
  at = 100;
  const expired = await runner.poll(job.id);
  assert.equal(expired.job.status, "expired");
  assert.deepEqual(cancelled, ["remote-1"]);
  assert.equal(expired.results[0]!.state, "expired");
  assert.deepEqual(store.openJobs(), []);

  const again = await runner.resubmitExpired(job.id);
  assert.equal(again?.remoteId, "remote-2");
  assert.deepEqual(
    runner.resultsForTask("slow").map((r) => r.state),
    ["expired", "pending"],
  );
});

test("a failed submit is stored as failed, and network errors keep a job open", async () => {
  let fail = true;
  const adapter: BatchAdapter = {
    create: () => (fail ? Promise.reject(new Error("HTTP 500")) : Promise.resolve("r1")),
    status: () => Promise.reject(new Error("offline")),
    results: () => Promise.resolve([]),
    cancel: () => Promise.resolve(),
  };
  const runner = new BatchRunner(new BatchStore(":memory:"), { openai: adapter }, () => 0, 100);
  await assert.rejects(runner.submit("openai", [{ taskId: "x", request: {} }]), /HTTP 500/);
  assert.equal(runner.resultsForTask("x")[0]!.state, "errored");

  fail = false;
  const job = await runner.submit("openai", [{ taskId: "y", request: {} }]);
  const poll = await runner.poll(job.id);
  assert.equal(poll.job.status, "in_progress");
  assert.equal(poll.job.error, "offline");
});
