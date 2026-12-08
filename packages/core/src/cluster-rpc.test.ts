import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, connect, type Server } from "node:net";
import { assertSafeBind, engineParity, gateAllows, isLanIp, isLoopbackIp, newSessionToken, openRpcForward, RpcHost, rpcServerArgs, rpcServerPath, type RpcChild, type RpcHostDeps } from "./cluster-rpc.js";

/** A fake rpc-server: echoes every byte, counts connections. Started by the fake `spawn`, so no program runs. */
function fakeDeps(opts: { exists?: boolean } = {}) {
  const state = { servers: [] as Server[], connections: 0, killed: 0, args: [] as string[], command: "" };
  const deps: RpcHostDeps = {
    exists: () => opts.exists ?? true,
    freePort: async () => {
      const s = createServer();
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
      const port = (s.address() as { port: number }).port;
      await new Promise<void>((r) => s.close(() => r()));
      return port;
    },
    spawn: (command, args) => {
      state.command = command;
      state.args = args;
      const srv = createServer((c) => {
        state.connections++;
        c.on("error", () => undefined);
        c.pipe(c);
      });
      srv.listen(Number(args[3]), "127.0.0.1");
      state.servers.push(srv);
      const child: RpcChild = {
        kill: () => {
          state.killed++;
          srv.close();
        },
        once: () => undefined,
      };
      return child;
    },
  };
  return { deps, state };
}

/** Sends `text` through a loopback port and returns what comes back (or "" when the connection was closed). */
function roundTrip(port: number, text: string): Promise<string> {
  return new Promise((done) => {
    const c = connect({ host: "127.0.0.1", port });
    let got = "";
    c.on("data", (d) => {
      got += d.toString();
      if (got.length >= text.length) c.end();
    });
    c.on("error", () => done(got));
    c.on("close", () => done(got));
    c.on("connect", () => c.write(text));
    setTimeout(() => c.destroy(), 1500).unref();
  });
}

test("address checks: loopback and home network only, never 0.0.0.0 or a public address", () => {
  for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.ok(isLoopbackIp(ip), ip);
  for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.9", "100.64.0.5", "169.254.1.1", "fe80::1", "fd12::1"]) assert.ok(isLanIp(ip), ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "0.0.0.0", "300.1.1.1", "evil.com"]) assert.ok(!isLanIp(ip), ip);
  assert.equal(assertSafeBind("127.0.0.1"), "127.0.0.1");
  assert.equal(assertSafeBind("192.168.1.20"), "192.168.1.20");
  for (const bad of ["0.0.0.0", "::", "", "localhost", "8.8.8.8", "::ffff:192.168.1.1", "example.com"]) assert.throws(() => assertSafeBind(bad), /refusing/, bad);
  assert.ok(gateAllows("127.0.0.1", ["10.0.0.9"]), "this computer (the tunnel) always");
  assert.ok(gateAllows("10.0.0.9", ["10.0.0.9"]));
  assert.ok(gateAllows("::ffff:10.0.0.9", ["10.0.0.9"]));
  assert.ok(!gateAllows("10.0.0.8", ["10.0.0.9"]), "a home address not on the list");
  assert.ok(!gateAllows("203.0.113.9"), "a public address never");
  assert.ok(!gateAllows(undefined));
});

test("both computers must run the same engine build", () => {
  assert.deepEqual(engineParity("b12110", "b12110"), { ok: true, build: "b12110" });
  assert.deepEqual(engineParity("b12110", "b12111"), { ok: false, why: "build-mismatch" });
  assert.deepEqual(engineParity(undefined, "b1"), { ok: false, why: "unknown-build" });
  assert.deepEqual(engineParity("latest", "latest"), { ok: false, why: "unknown-build" });
});

test("rpc-server is the sibling of llama-server, on loopback, with a fresh token each time", () => {
  assert.equal(rpcServerPath("/e/llama/llama-server").replace(/\\/g, "/"), "/e/llama/rpc-server");
  assert.match(rpcServerPath("C:\\x\\llama-server.exe").replace(/\\/g, "/"), /rpc-server\.exe$/);
  assert.deepEqual(rpcServerArgs(50052), ["-H", "127.0.0.1", "-p", "50052"]);
  assert.match(newSessionToken(), /^[0-9a-f]{64}$/);
  assert.notEqual(newSessionToken(), newSessionToken());
});

test("host + forward carry bytes with the right token; a wrong token reaches nothing", async () => {
  const { deps, state } = fakeDeps();
  const host = new RpcHost(deps);
  const s = await host.start({ llamaServerPath: "/e/llama-server", build: "b12110", peerBuild: "b12110" });
  assert.equal(s.host, "127.0.0.1");
  assert.deepEqual(state.args.slice(0, 2), ["-H", "127.0.0.1"]);
  assert.deepEqual(host.status(), { running: true, host: "127.0.0.1", port: s.port, build: "b12110" });
  assert.ok(!JSON.stringify(host.status()).includes(s.token), "status never shows the token");

  const good = await openRpcForward(`127.0.0.1:${s.port}`, s.token);
  assert.equal(await roundTrip(good.port, "hello rpc"), "hello rpc");
  assert.equal(state.connections, 1);
  await good.close();

  const bad = await openRpcForward(`127.0.0.1:${s.port}`, "wrong-token");
  assert.equal(await roundTrip(bad.port, "hello"), "", "the gate drops it");
  await bad.close();
  // A raw client that skips the handshake gets nothing either, and the fake server never saw it.
  assert.equal(await roundTrip(s.port, "GET / HTTP/1.1\n"), "");
  assert.equal(state.connections, 1);

  await host.stop();
  assert.equal(state.killed, 1);
  assert.deepEqual(host.status(), { running: false });
});

test("start refuses a different build, a missing program and an unsafe address, and starts nothing", async () => {
  const a = fakeDeps();
  await assert.rejects(new RpcHost(a.deps).start({ llamaServerPath: "/e/llama-server", build: "b1", peerBuild: "b2" }), /build-mismatch/);
  await assert.rejects(new RpcHost(a.deps).start({ llamaServerPath: "/e/llama-server", build: undefined }), /unknown-build/);
  await assert.rejects(new RpcHost(fakeDeps({ exists: false }).deps).start({ llamaServerPath: "/e/llama-server", build: "b1" }), /rpc-server-missing/);
  await assert.rejects(new RpcHost(a.deps).start({ llamaServerPath: "/e/llama-server", build: "b1", bindHost: "0.0.0.0" }), /refusing/);
  assert.equal(a.state.servers.length, 0, "no program was started by any refusal");
});

test("a new start replaces the old session and the old token stops working", async () => {
  const { deps, state } = fakeDeps();
  const host = new RpcHost(deps);
  const first = await host.start({ llamaServerPath: "/e/llama-server", build: "b1" });
  const second = await host.start({ llamaServerPath: "/e/llama-server", build: "b1" });
  assert.equal(state.killed, 1);
  const old = await openRpcForward(`127.0.0.1:${second.port}`, first.token);
  assert.equal(await roundTrip(old.port, "x"), "");
  await old.close();
  await host.stop();
});

test("the forward refuses a malformed helper address", async () => {
  await assert.rejects(openRpcForward("a b:1", "t"), /bad helper address/);
  await assert.rejects(openRpcForward("host:99999", "t"), /bad helper address/);
});
