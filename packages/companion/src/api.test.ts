import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApi, TICKET_MS, Tickets, type ApiDeps } from "./api.js";

let clock = 1_000_000;
const tickets = new Tickets(() => clock);

const deps: ApiDeps = {
  token: "secret-key",
  version: "9.9.9",
  status: async () => ({}) as never,
  command: async (name) => ({ ok: name !== "chat", say: { en: `ran ${String(name)}`, he: "" } }),
  page: async () => "<html>page</html>",
  quickPage: async () => "<html>quick</html>",
  tickets,
};

async function withApi(fn: (call: (path: string, init?: RequestInit & { key?: string | null }) => Promise<Response>) => Promise<void>): Promise<void> {
  // The port is needed for the Host check before it is known: listen on 0, then rebuild with the real port.
  const probe = createApi(deps, 0);
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  const server = createApi(deps, port);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const call = (path: string, init: RequestInit & { key?: string | null } = {}) => {
    const headers = new Headers(init.headers);
    if (init.key !== null) headers.set("authorization", `Bearer ${init.key ?? "secret-key"}`);
    return fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers });
  };
  try {
    await fn(call);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("health and the page need no key; the page holds no data", async () => {
  await withApi(async (call) => {
    assert.deepEqual(await (await call("/health", { key: null })).json(), { ok: true, companion: true, version: "9.9.9" });
    assert.match(await (await call("/", { key: null })).text(), /page/);
    const quick = await call("/quick", { key: null });
    assert.match(await quick.text(), /quick/);
    assert.match(quick.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  });
});

test("the API refuses a missing or wrong key", async () => {
  await withApi(async (call) => {
    assert.equal((await call("/api/companion/status", { key: null })).status, 401);
    assert.equal((await call("/api/companion/status", { key: "nope" })).status, 401);
    assert.equal((await call("/api/companion/status")).status, 200);
  });
});

test("the pages get the key for a one-time ticket, never in their address", async () => {
  await withApi(async (call) => {
    const trade = (ticket: unknown) => call("/api/ticket", { key: null, method: "POST", body: JSON.stringify({ ticket }) });
    const t = tickets.issue();
    assert.match(t, /^[0-9a-f]{32}$/);
    assert.deepEqual(await (await trade(t)).json(), { key: "secret-key" });
    assert.equal((await trade(t)).status, 401, "used once only");
    const late = tickets.issue();
    clock += TICKET_MS + 1;
    assert.equal((await trade(late)).status, 401, "expired");
    assert.equal((await trade("not-a-ticket")).status, 401);
    assert.equal((await trade(42)).status, 401);
    const other = await fetch(new URL("/api/ticket", (await call("/health", { key: null })).url), { method: "POST", headers: { origin: "http://evil.example" }, body: JSON.stringify({ ticket: tickets.issue() }) });
    assert.equal(other.status, 403, "another website cannot trade a ticket");
  });
});

test("ten wrong keys in a minute lock the guessing out", async () => {
  await withApi(async (call) => {
    for (let i = 0; i < 10; i++) await call("/mcp", { key: "bad", method: "POST", body: "{}" });
    assert.equal((await call("/mcp", { key: "bad", method: "POST", body: "{}" })).status, 429);
  });
});

test("a command runs; a refused one is a 409; bad bodies are 400", async () => {
  await withApi(async (call) => {
    const ok = await call("/api/companion/command", { method: "POST", body: JSON.stringify({ name: "restart" }) });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { say: { en: string } }).say.en, "ran restart");
    assert.equal((await call("/api/companion/command", { method: "POST", body: JSON.stringify({ name: "chat" }) })).status, 409);
    assert.equal((await call("/api/companion/command", { method: "POST", body: "{not json" })).status, 400);
    assert.equal((await call("/api/companion/command", { method: "POST", body: "x".repeat(5000) })).status, 400);
  });
});

test("MCP works over POST /mcp and a notification gets 202", async () => {
  await withApi(async (call) => {
    const list = await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    assert.ok(((await list.json()) as { result: { tools: unknown[] } }).result.tools.length > 3);
    assert.equal((await call("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })).status, 202);
  });
});

test("another website cannot use it: wrong Origin is refused", async () => {
  await withApi(async (call) => {
    const r = await call("/api/companion/status", { headers: { origin: "https://evil.example" } });
    assert.equal(r.status, 403);
  });
});
