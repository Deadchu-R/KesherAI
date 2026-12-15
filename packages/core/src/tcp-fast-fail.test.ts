import assert from "node:assert/strict";
import { Socket, type TcpNetConnectOpts } from "node:net";
import { test } from "node:test";
import { probeTcp } from "@kesher/shared";
import { httpPing, LinkProbes } from "./cluster-nodes.js";
import { HttpTransport } from "./mcp-transports.js";

test("stalled localhost, LAN and MCP TCP connections fail without waiting for HTTP", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sockets: Socket[] = [];
  const targets: TcpNetConnectOpts[] = [];
  t.mock.method(Socket.prototype, "connect", function (this: Socket, options: TcpNetConnectOpts) {
    sockets.push(this);
    targets.push(options);
    return this;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("HTTP called for an unreachable endpoint"));

  const local = probeTcp("http://127.0.0.1:7420");
  const lan = new LinkProbes().read("peer", httpPing("http://192.168.1.2:7420", ""));
  const mcp = new HttpTransport({ id: "test", name: "Test", transport: "http", enabled: true, url: "https://mcp.example.test/rpc" }, async () => undefined, async () => false);
  const remote = assert.rejects(mcp.request("initialize"), /fetch failed/);

  await Promise.resolve();
  assert.deepEqual(targets, [
    { host: "127.0.0.1", port: 7420 },
    { host: "192.168.1.2", port: 7420 },
    { host: "mcp.example.test", port: 443 },
  ]);
  assert.ok(sockets.every((socket) => !socket.destroyed));
  t.mock.timers.tick(500);

  assert.equal(await local, false);
  assert.deepEqual(await lan, { link: "down", answered: 0 });
  await remote;
  assert.ok(sockets.every((socket) => socket.destroyed));
  assert.equal(fetch.mock.callCount(), 0);
});

test("a TCP probe closes its socket on connection, refusal and cancellation", async (t) => {
  const sockets: Socket[] = [];
  t.mock.method(Socket.prototype, "connect", function (this: Socket) {
    sockets.push(this);
    return this;
  });

  const local = "http://127.0.0.1:7420";
  const connected = probeTcp(local);
  sockets[0]!.emit("connect");
  assert.equal(await connected, true);
  assert.ok(sockets[0]!.destroyed);

  const refused = probeTcp(local);
  sockets[1]!.emit("error", new Error("ECONNREFUSED"));
  assert.equal(await refused, false);
  assert.ok(sockets[1]!.destroyed);

  const controller = new AbortController();
  const cancelled = probeTcp(local, controller.signal);
  controller.abort();
  assert.equal(await cancelled, false);
  assert.ok(sockets[2]!.destroyed);
});
