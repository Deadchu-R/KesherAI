import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { packUeMessage, parseUeMessage, UE_MESSAGE_TYPE, UE_MULTICAST } from "./multicast-discovery.js";
import { connectUeEditor, type UeEditor } from "./python-remote-execution.js";

test("a framed message carries its JSON body and needs all its bytes", () => {
  assert.deepEqual({ ...UE_MULTICAST }, { group: "239.0.0.1", port: 6766 });
  const bytes = packUeMessage(UE_MESSAGE_TYPE.ping, { hello: "world" });
  assert.equal(bytes.length, 12 + Buffer.byteLength('{"hello":"world"}'));
  assert.equal(parseUeMessage(bytes.subarray(0, 5)), null);
  const parsed = parseUeMessage(bytes);
  assert.ok(parsed);
  assert.equal(parsed.message.type, UE_MESSAGE_TYPE.ping);
  assert.deepEqual(parsed.message.body, { hello: "world" });
  assert.equal(parsed.used, bytes.length);
  assert.throws(() => parseUeMessage(Buffer.alloc(24, 7)), /Not a Python Remote Execution/);
});

test("a multicast ping finds a fake UE4.27 editor and the session returns project name and engine version", async () => {
  const state = { pings: 0, opened: false, commands: [] as string[] };
  let tcpPort = 0;

  // The fake editor: a TCP command endpoint that answers every command with
  // the two tagged lines a real UE4.27 editor would print.
  const tcpConns = new Set<Socket>();
  const tcp: Server = createServer((sock) => {
    tcpConns.add(sock);
    sock.on("error", () => undefined);
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        let parsed: ReturnType<typeof parseUeMessage>;
        try {
          parsed = parseUeMessage(buf);
        } catch {
          sock.destroy();
          return;
        }
        if (!parsed) return;
        buf = buf.subarray(parsed.used);
        const message = parsed.message;
        if (message.type === UE_MESSAGE_TYPE.openConnection) state.opened = true;
        if (message.type === UE_MESSAGE_TYPE.command) {
          const body = message.body as { command?: string };
          state.commands.push(body.command ?? "");
          sock.write(
            packUeMessage(UE_MESSAGE_TYPE.commandResultWithOutput, {
              success: true,
              result: "",
              output: ["KESHER_ENGINE=4.27.2", "KESHER_PROJECT=SampleProject"],
            }),
          );
        }
      }
    });
  });
  await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
  tcpPort = (tcp.address() as AddressInfo).port;

  const udp = createSocket({ type: "udp4", reuseAddr: true });
  udp.on("error", () => undefined);

  let editor: UeEditor | undefined;
  try {
    await new Promise<void>((resolve) => udp.bind(UE_MULTICAST.port, resolve));
    udp.addMembership(UE_MULTICAST.group);
    udp.on("message", (buf: Buffer, rinfo) => {
      let parsed: ReturnType<typeof parseUeMessage>;
      try {
        parsed = parseUeMessage(buf);
      } catch {
        return;
      }
      if (!parsed || parsed.message.type !== UE_MESSAGE_TYPE.ping) return;
      state.pings += 1;
      const pong = packUeMessage(UE_MESSAGE_TYPE.pong, { node_id: "ue-test-node", command_endpoint: `127.0.0.1:${tcpPort}` });
      // An editor may answer over multicast or back to where the ping came from; do both.
      udp.send(pong, UE_MULTICAST.port, UE_MULTICAST.group);
      udp.send(pong, rinfo.port, rinfo.address);
    });

    editor = await connectUeEditor({ discoverTimeoutMs: 3000, commandTimeoutMs: 3000 });
    assert.equal(editor.node.nodeId, "ue-test-node");
    assert.equal(editor.engineVersion, "4.27.2");
    assert.equal(editor.projectName, "SampleProject");
    assert.ok(state.pings >= 1, `the ping went to ${UE_MULTICAST.group}:${UE_MULTICAST.port}`);
    assert.equal(state.opened, true, "the session opened on the command endpoint");
    assert.match(state.commands[0] ?? "", /get_engine_version/);
    const again = await editor.session.runPython("print('again')", 3000);
    assert.equal(again.success, true);
    assert.equal(state.commands.length, 2);
  } finally {
    editor?.session.close();
    await new Promise<void>((resolve) => {
      for (const conn of tcpConns) conn.destroy();
      tcp.close(() => resolve());
    });
    try {
      await new Promise<void>((resolve) => udp.close(() => resolve()));
    } catch {
      // the socket never bound
    }
  }
});
