import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AppIpcServer, connectIpc, ipcEndpoint, RpcError, type RpcPeer, type TurnRunner } from "./app-ipc.js";

/** A runner that streams a message, asks to run a command, and runs it only when accepted. */
const runner: TurnRunner = async (ctx) => {
  const message = ctx.startItem({ type: "agentMessage", text: "" });
  ctx.itemDelta(message.id, "Running ls");
  ctx.completeItem({ ...message, text: "Running ls" });
  const command = ctx.startItem({ type: "commandExecution", command: "ls" });
  const decision = await ctx.requestApproval({ itemId: command.id, reason: "List files", command: "ls" });
  if (ctx.signal.aborted) return;
  ctx.completeItem({ ...command, status: decision === "accept" ? "completed" : "declined" });
};

async function withServer(runTurn: TurnRunner, body: (client: RpcPeer, events: { method: string; params: Record<string, unknown> }[]) => Promise<void>): Promise<void> {
  const server = new AppIpcServer({ runTurn });
  await server.listen(ipcEndpoint(`test-${randomUUID().slice(0, 8)}`));
  const client = await connectIpc(server.address);
  const events: { method: string; params: Record<string, unknown> }[] = [];
  client.onNotification("*", (n) => events.push(n as { method: string; params: Record<string, unknown> }));
  try {
    await body(client, events);
  } finally {
    client.close();
    await server.close();
  }
}

function waitFor(events: { method: string }[], method: string): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (events.some((e) => e.method === method)) resolve();
      else setTimeout(check, 5);
    };
    check();
  });
}

test("ipcEndpoint: a named pipe on Windows, a socket file elsewhere", () => {
  assert.equal(ipcEndpoint("apps", "win32"), "\\\\.\\pipe\\kesher-apps");
  assert.match(ipcEndpoint("apps", "linux"), /kesher-apps\.sock$/);
  assert.throws(() => ipcEndpoint("../x"));
});

test("a turn streams Thread/Turn/Item events and pauses until the client approves", async () => {
  await withServer(runner, async (client, events) => {
    const approvals: Record<string, unknown>[] = [];
    client.onRequest("item/requestApproval", (params) => {
      approvals.push(params as Record<string, unknown>);
      assert.equal(events.at(-1)?.method, "turn/paused");
      return { decision: "accept" };
    });
    const init = await client.request<{ serverInfo: { protocol: string } }>("initialize", {});
    assert.equal(init.serverInfo.protocol, "jsonrpc-2.0");
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {});
    const { turn } = await client.request<{ turn: { id: string; status: string } }>("turn/start", { threadId: thread.id, input: "list files" });
    assert.equal(turn.status, "inProgress");
    await waitFor(events, "turn/completed");
    assert.deepEqual(events.map((e) => e.method), [
      "thread/started", "turn/started",
      "item/started", "item/delta", "item/completed",
      "item/started", "turn/paused", "turn/resumed", "item/completed",
      "turn/completed",
    ]);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0]!.command, "ls");
    const done = events.at(-1)!.params.turn as { status: string; items: { status?: string }[] };
    assert.equal(done.status, "completed");
    assert.equal(done.items[1]!.status, "completed");
  });
});

test("a declined approval resumes the turn with the decline", async () => {
  await withServer(runner, async (client, events) => {
    client.onRequest("item/requestApproval", () => ({ decision: "decline" }));
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {});
    await client.request("turn/start", { threadId: thread.id });
    await waitFor(events, "turn/completed");
    const done = events.at(-1)!.params.turn as { status: string; items: { status?: string }[] };
    assert.equal(done.status, "completed");
    assert.equal(done.items[1]!.status, "declined");
  });
});

test("turn/interrupt ends a paused turn cleanly", async () => {
  await withServer(runner, async (client, events) => {
    client.onRequest("item/requestApproval", () => new Promise(() => undefined)); // never answers
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {});
    const { turn } = await client.request<{ turn: { id: string } }>("turn/start", { threadId: thread.id });
    await waitFor(events, "turn/paused");
    await assert.rejects(client.request("turn/start", { threadId: thread.id }), RpcError);
    await client.request("turn/interrupt", { threadId: thread.id, turnId: turn.id });
    const last = events.at(-1)!;
    assert.equal(last.method, "turn/completed");
    assert.equal((last.params.turn as { status: string }).status, "interrupted");
    assert.ok(!events.some((e) => e.method === "turn/resumed"));
  });
});

test("a client that leaves while a turn is paused declines the approval and aborts the turn", async () => {
  let ended: Promise<string> | undefined;
  const server = new AppIpcServer({
    runTurn: (ctx) => {
      ended = ctx.requestApproval({ reason: "wait" }).then((decision) => `${decision}:${ctx.signal.aborted}`);
      return ended.then(() => undefined);
    },
  });
  await server.listen(ipcEndpoint(`test-${randomUUID().slice(0, 8)}`));
  try {
    const client = await connectIpc(server.address);
    const paused = new Promise<void>((resolve) => client.onNotification("turn/paused", () => resolve()));
    client.onRequest("item/requestApproval", () => new Promise(() => undefined));
    const { thread } = await client.request<{ thread: { id: string } }>("thread/start", {});
    await client.request("turn/start", { threadId: thread.id });
    await paused;
    client.close();
    assert.equal(await ended, "decline:true");
  } finally {
    await server.close();
  }
});

test("unknown methods and bad params answer with JSON-RPC errors", async () => {
  await withServer(runner, async (client) => {
    await assert.rejects(client.request("nope"), (error: RpcError) => error.code === -32601);
    await assert.rejects(client.request("turn/start", { threadId: "missing" }), (error: RpcError) => error.code === -32602);
  });
});
