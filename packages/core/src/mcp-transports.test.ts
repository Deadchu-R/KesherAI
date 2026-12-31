import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { HttpTransport, McpOverloaded, StdioTransport } from "./mcp-transports.js";

const config = { id: "test", name: "Test", enabled: true };

function mockHttp(t: TestContext, respond: (id: number) => Response) {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const { id } = JSON.parse(String(init.body)) as { id: number };
    return respond(id);
  });
  const transport = new HttpTransport({ ...config, transport: "http", url: "https://example.invalid/mcp" }, async () => undefined, async () => false);
  return { transport, fetch };
}

function overloaded(id: number, retry_after_ms: number) {
  return { jsonrpc: "2.0", id, error: { code: -32000, message: "Server overloaded", data: { retry_after_ms } } };
}

test("HTTP retries a JSON-RPC overload after the requested delay with a new request ID", async (t) => {
  const ids: number[] = [];
  const times: number[] = [];
  const { transport } = mockHttp(t, (id) => {
    ids.push(id);
    times.push(performance.now());
    return ids.length === 1
      ? Response.json(overloaded(id, 400), { status: 503 })
      : Response.json({ jsonrpc: "2.0", id, result: { ok: true } });
  });
  assert.deepEqual(await transport.request("tools/call"), { ok: true });
  assert.deepEqual(ids, [1, 2]);
  assert.ok(times[1]! - times[0]! >= 395);
});

test("HTTP surfaces the last overload hint after two retries, including over SSE", async (t) => {
  const { transport, fetch } = mockHttp(t, (id) => new Response(
    `data: ${JSON.stringify(overloaded(id, id * 10))}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));
  await assert.rejects(transport.request("tools/call"), (e) =>
    e instanceof McpOverloaded && e.code === -32000 && e.retry_after_ms === 30 && e.message.includes("retry_after_ms: 30"));
  assert.equal(fetch.mock.callCount(), 3);
});

test("HTTP surfaces long retry hints and avoids replaying unrelated JSON-RPC errors", async (t) => {
  const { transport, fetch } = mockHttp(t, (id) => id === 1
    ? Response.json(overloaded(id, 60_000))
    : Response.json({ jsonrpc: "2.0", id, error: { ...overloaded(id, 0).error, code: -32602 } }));
  await assert.rejects(transport.request("tools/call"), (e) => e instanceof McpOverloaded && e.retry_after_ms === 60_000);
  assert.equal(fetch.mock.callCount(), 1);
  await assert.rejects(transport.request("tools/call"), { message: "Server overloaded" });
  assert.equal(fetch.mock.callCount(), 2);
});

test("aborting during overload backoff prevents another HTTP request", async (t) => {
  const stop = new AbortController();
  const { transport, fetch } = mockHttp(t, (id) => {
    setImmediate(() => stop.abort());
    return Response.json(overloaded(id, 400));
  });
  await assert.rejects(transport.request("tools/call", {}, stop.signal), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 1);
});

test("closing the HTTP transport during backoff prevents another request", async (t) => {
  const { transport, fetch } = mockHttp(t, (id) => {
    setImmediate(() => transport.close());
    return Response.json(overloaded(id, 0));
  });
  await assert.rejects(transport.request("tools/call"), { message: "The service connection is closed." });
  assert.equal(fetch.mock.callCount(), 1);
});

test("stdio retries an explicit overload even without a delay hint", async (t) => {
  const program = `
    const readline = require("node:readline").createInterface({ input: process.stdin });
    let calls = 0;
    readline.on("line", (line) => {
      const { id } = JSON.parse(line);
      const reply = ++calls === 1
        ? { error: { code: -32000, message: "Queue full" } }
        : { result: { calls, id } };
      console.log(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
    });
  `;
  const transport = new StdioTransport({
    ...config, transport: "stdio", command: process.execPath, args: ["--input-type=commonjs", "-e", program],
  }, () => undefined);
  t.after(() => transport.close());
  assert.deepEqual(await transport.request("tools/call"), { calls: 2, id: 2 });
});
