import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerRemoteAuth } from "./auth.js";
import { DeviceKeys, type DeviceKey } from "./device-keys.js";
import { closeDeviceSockets } from "./device-sockets.js";

/** A server with one paired-device route, through the remote auth hook, listening on a free port. */
async function serve(keys: DeviceKeys) {
  const a = Fastify();
  registerRemoteAuth(a, () => "shared-token-123", {}, undefined, {
    find: (k) => keys.find(k),
    seen: (d, addr) => keys.seen(d as DeviceKey, addr),
    devicesOnly: () => false,
    idleDays: () => 0,
  });
  a.get("/api/sessions", async () => ({ ok: true }));
  // A request a phone holds open (like its event stream), so removing the device must cut it.
  a.get("/api/stream", (_req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream" });
    reply.raw.write("data: hi\n\n");
  });
  await a.listen({ port: 0, host: "127.0.0.1" });
  const port = (a.server.address() as { port: number }).port;
  return { a, url: `http://127.0.0.1:${port}` };
}

test("trusted devices: a new phone waits for approval, then works; removing it closes its stream at once", async () => {
  const list: DeviceKey[] = [];
  const keys = new DeviceKeys(() => list, async () => undefined);
  const key = await keys.issue("Pixel", undefined, undefined, true);
  const { a, url } = await serve(keys);
  try {
    // Remote requests (not from this computer): forwarded-for makes them look like they come from outside.
    const headers = { authorization: `Bearer ${key}`, "cf-connecting-ip": "203.0.113.5" };
    const before = await fetch(`${url}/api/sessions`, { headers });
    assert.equal(before.status, 403);
    assert.equal(((await before.json()) as { code?: string }).code, "device-pending");

    const id = list[0]!.id;
    assert.equal(await keys.approve(id), true);
    assert.equal(await keys.approve(id), false, "approving twice does nothing");
    const after = await fetch(`${url}/api/sessions`, { headers });
    assert.equal(after.status, 200);

    const stream = await fetch(`${url}/api/stream`, { headers });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    await reader.read();
    await keys.remove(id);
    assert.ok(closeDeviceSockets(id) >= 1);
    await assert.rejects(async () => {
      for (;;) if ((await reader.read()).done) throw new Error("stream ended");
    });
    const gone = await fetch(`${url}/api/sessions`, { headers });
    assert.equal(gone.status, 401);
  } finally {
    await a.close();
  }
});
