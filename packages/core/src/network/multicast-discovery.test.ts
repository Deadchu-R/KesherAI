import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { discoverUeNodes, parseUeAnswer, UE_MULTICAST_ADDRESS, UE_MULTICAST_PORT, UE_PING } from "./multicast-discovery.js";
import { UeRemoteSession } from "./remote-exec.js";

test("parseUeAnswer: a pong with node_id and command_endpoint, anything else is not an answer", () => {
  const n = parseUeAnswer(JSON.stringify({ command: "pong", node_id: "abc", command_endpoint: "127.0.0.1:7777" }), { address: "127.0.0.1", port: 6766 });
  assert.deepEqual(n, { nodeId: "abc", commandEndpoint: "127.0.0.1:7777", address: "127.0.0.1", port: 6766 });
  const withPort = parseUeAnswer(JSON.stringify({ type: "pong", node_id: "x", command_endpoint: { host: "127.0.0.1", port: 9 } }), { address: "10.0.0.2", port: 1 });
  assert.equal(withPort?.commandEndpoint, "127.0.0.1:9");
  for (const bad of ["not json", "{}", JSON.stringify({ command: "pong" }), JSON.stringify({ command: "ping", node_id: "a", command_endpoint: "h:1" }), JSON.stringify({ command: "pong", node_id: "a" }), "null", "42"]) {
    assert.equal(parseUeAnswer(bad, { address: "127.0.0.1", port: 6766 }), undefined, bad);
  }
});

test("the ping is the remote_execution.py ping, to the Unreal group and port", () => {
  assert.equal(UE_MULTICAST_ADDRESS, "239.0.0.1");
  assert.equal(UE_MULTICAST_PORT, 6766);
  assert.deepEqual(JSON.parse(UE_PING), { command: "ping" });
});

test("discoverUeNodes: sends the multicast ping and returns the nodes that answered", async () => {
  // A fake Unreal node: joins the group and answers pings with a pong.
  const answer = JSON.stringify({ command: "pong", node_id: "ue4-node", command_endpoint: "127.0.0.1:47777" });
  const fake = createSocket({ type: "udp4", reuseAddr: true });
  await new Promise<void>((r) => fake.bind(UE_MULTICAST_PORT, () => r()));
  fake.addMembership(UE_MULTICAST_ADDRESS);
  fake.on("message", (buf, rinfo) => {
    if (buf.toString() === UE_PING) fake.send(answer, rinfo.port, rinfo.address);
  });
  try {
    const nodes = await discoverUeNodes(800);
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0]!.nodeId, "ue4-node");
    assert.equal(nodes[0]!.commandEndpoint, "127.0.0.1:47777");
  } finally {
    fake.close();
  }
});

test("discoverUeNodes: no editor answering gives an empty list, not an error", async () => {
  // Nothing answers on the group (a short timeout, and the group may be blocked here).
  assert.deepEqual(await discoverUeNodes(300), []);
});

/** A fake Unreal command channel: newline-delimited JSON, answers ping and execute. */
function fakeCommandChannel(): Promise<{ port: number; close: () => void; seen: string[] }> {
  return new Promise((res) => {
    const seen: string[] = [];
    const srv = createServer((c) => {
      let buf = "";
      c.setEncoding("utf8");
      c.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          seen.push(line);
          const m = JSON.parse(line) as Record<string, unknown>;
          if (m.command === "ping") c.write(JSON.stringify({ command: "pong", node_id: "ue4-node" }) + "\n");
          else if (m.command === "execute") c.write(JSON.stringify({ command: "execute", return_value: "{\"project\":\"TestProj\",\"engine\":\"4.27.2\"}" }) + "\n");
        }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      res({ port, seen, close: () => srv.close() });
    });
  });
}

test("UeRemoteSession: TCP to the command_endpoint, ping, execute, session info (project + engine version)", async () => {
  const ch = await fakeCommandChannel();
  try {
    const session = await UeRemoteSession.connect({ nodeId: "ue4-node", commandEndpoint: `127.0.0.1:${ch.port}`, address: "127.0.0.1", port: 6766 });
    try {
      const pong = await session.ping();
      assert.equal(pong.command, "pong");
      const info = await session.sessionInfo();
      assert.deepEqual(info, { project: "TestProj", engine: "4.27.2" });
      assert.deepEqual(ch.seen.map((l) => (JSON.parse(l) as Record<string, unknown>).command), ["ping", "execute"]);
    } finally {
      session.close();
    }
  } finally {
    ch.close();
  }
});

test("UeRemoteSession.connect: a bad endpoint is refused, a dead one times out", async () => {
  await assert.rejects(() => UeRemoteSession.connect({ nodeId: "x", commandEndpoint: "no-port", address: "127.0.0.1", port: 1 }), /Bad command_endpoint/);
  await assert.rejects(() => UeRemoteSession.connect({ nodeId: "x", commandEndpoint: "127.0.0.1:1", address: "127.0.0.1", port: 1 }, 500), /ECONNREFUSED|No answer/);
});


