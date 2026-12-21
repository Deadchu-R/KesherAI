import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ChatStreamEvent } from "@kesher/shared";
import { kesherdChat, kesherdHealthy } from "./kesherd-client.js";
import type { ProviderChatRequest } from "./provider.js";

const req: ProviderChatRequest = { providerModelId: "m", messages: [{ role: "user", content: "hi" }] };

async function* ts(): AsyncGenerator<ChatStreamEvent> {
  yield { type: "delta", text: "ts" };
  yield { type: "done" };
}

async function collect(it: AsyncIterable<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

async function withDaemon(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = createServer((rq, rs) => {
    if (rq.url === "/health") return void rs.end("ok");
    rs.writeHead(200, { "content-type": "text/event-stream" });
    rs.write(`data: ${JSON.stringify({ type: "delta", text: "rs" })}\n\n`);
    rs.end(`data: ${JSON.stringify({ type: "done" })}\n\n`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test("flag on and healthy: streams through kesherd", async () => {
  await withDaemon(async (baseUrl) => {
    const evs = await collect(kesherdChat({ enabled: true, baseUrl }, req, ts));
    assert.deepEqual(evs, [{ type: "delta", text: "rs" }, { type: "done" }]);
  });
});

test("flag off: uses the TypeScript path", async () => {
  await withDaemon(async (baseUrl) => {
    const evs = await collect(kesherdChat({ enabled: false, baseUrl }, req, ts));
    assert.equal((evs[0] as { text: string }).text, "ts");
  });
});

test("kesherd not reachable: falls back", async () => {
  const o = { enabled: true, baseUrl: "http://127.0.0.1:1", healthTimeoutMs: 300 };
  assert.equal(await kesherdHealthy(o), false);
  const evs = await collect(kesherdChat(o, req, ts));
  assert.equal((evs[0] as { text: string }).text, "ts");
});
