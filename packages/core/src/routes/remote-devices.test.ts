import { test } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { DeviceKeys, type BlockedDevice, type DeviceKey } from "../device-keys.js";
import { registerRemoteAuth } from "../auth.js";
import type { KesherServices } from "../services.js";
import { remoteDeviceRoutes } from "./remote-devices.js";
import { pairRoutes } from "./pair.js";
import type { AccessLog } from "../access-log.js";

test("Revoke link: the old key is refused, a live stream closes within 200 ms, and the device cannot trade the shared token back silently", async () => {
  const devices: DeviceKey[] = [];
  const blocked: BlockedDevice[] = [];
  const keys = new DeviceKeys(() => devices, async () => undefined, () => blocked);
  const key = await keys.issue("Test phone");
  const id = devices[0]!.id;
  const sent: string[] = [];
  const app = Fastify();
  registerRemoteAuth(app, () => s.config.remote.token, {}, undefined, {
    find: (k) => keys.find(k),
    seen: (d, a) => keys.seen(d as DeviceKey, a),
    devicesOnly: () => false,
    idleDays: () => 0,
    track: (i, req, res) => keys.track(i, req, res),
  });
  // An event stream that stays open until something closes it (like /api/downloads/events).
  app.get("/api/test-stream", (_req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream" });
    reply.raw.write("data: hello\n\n");
  });
  app.get("/api/test-ping", async () => ({ ok: true }));
  let saves = 0;
  const s = { saveConfig: async () => void saves++, config: { remote: { token: "the-shared-token-123", devices, blocked, anywhereDevicesOnly: false, anywhereIdleDays: 0 } }, notifier: { send: async (n: { title: string }) => void sent.push(n.title) }, tunnel: { status: () => ({}) } } as unknown as KesherServices;
  await remoteDeviceRoutes(app, s, keys, { list: () => [], clear: async () => undefined } as unknown as AccessLog);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const port = (app.server.address() as AddressInfo).port;
  // As if through the internet link: not this computer.
  const outside = (auth: string) => ({ host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7", authorization: `Bearer ${auth}` });

  // The paired phone opens a live stream with its own key.
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const r = httpRequest({ port, path: "/api/test-stream", headers: outside(key) }, resolve);
    r.on("error", reject);
    r.end();
  });
  assert.equal(res.statusCode, 200);
  await new Promise((r) => res.once("data", r));
  const ended = new Promise<number>((resolve) => {
    const t0 = Date.now();
    res.on("end", () => resolve(Date.now() - t0));
    res.on("close", () => resolve(Date.now() - t0));
    res.resume();
  });

  // A phone may not revoke; the computer does, in one request.
  const fromPhone = await app.inject({ method: "POST", url: `/api/remote/devices/${id}/revoke`, remoteAddress: "203.0.113.7", headers: outside(key) });
  assert.equal(fromPhone.statusCode, 403);
  const revoked = await app.inject({ method: "POST", url: `/api/remote/devices/${id}/revoke`, headers: { host: "127.0.0.1:7420" } });
  assert.equal(revoked.statusCode, 200);
  assert.equal((revoked.json() as { closed: number }).closed, 1);
  assert.ok((await ended) < 200, "the live stream closes at once");
  assert.equal(devices.length, 0);
  assert.equal(blocked[0]?.name, "Test phone");
  assert.deepEqual(sent, ["A device's link was revoked"]);

  // The old key is now just a wrong key.
  const old = await app.inject({ url: "/api/test-ping", remoteAddress: "203.0.113.7", headers: outside(key) });
  assert.equal(old.statusCode, 401);
  // The shared token changed with the revoke and was saved: the copy the device may have kept opens nothing.
  const token = s.config.remote.token!;
  assert.notEqual(token, "the-shared-token-123");
  assert.ok(token.length >= 32);
  assert.equal(saves, 1);
  const kept = await app.inject({ url: "/api/test-ping", remoteAddress: "203.0.113.7", headers: outside("the-shared-token-123") });
  assert.equal(kept.statusCode, 401);
  // Trading the shared token for a new key under the same name (or from the same address) is refused: only a pairing
  // the user allows lets it back.
  const back = await app.inject({ method: "POST", url: "/api/remote/devices/exchange", remoteAddress: "203.0.113.8", headers: outside(token), payload: { device: "Test phone" } });
  assert.equal(back.statusCode, 403);
  // Another device is not affected.
  const other = await app.inject({ method: "POST", url: "/api/remote/devices/exchange", remoteAddress: "203.0.113.9", headers: { ...outside(token), "cf-connecting-ip": "203.0.113.9" }, payload: { device: "Laptop" } });
  assert.equal(other.statusCode, 200);
  // After the user allows a pairing, the block is lifted.
  await keys.unblock("Test phone");
  assert.equal(keys.isBlocked("Test phone", undefined), false);
  // Revoking a device that is gone already says so.
  assert.equal((await app.inject({ method: "POST", url: `/api/remote/devices/${id}/revoke`, headers: { host: "127.0.0.1:7420" } })).statusCode, 404);
  await app.close();
});

test("Revoked device: its old key is refused on every route, and a new key comes only from a pairing the user allows", async () => {
  const devices: DeviceKey[] = [];
  const blocked: BlockedDevice[] = [];
  const keys = new DeviceKeys(() => devices, async () => undefined, () => blocked);
  const oldKey = await keys.issue("Old phone");
  const id = devices[0]!.id;
  const s = { saveConfig: async () => undefined, config: { port: 7420, remote: { enabled: true, token: "the-shared-token-123", devices, blocked, anywhereDevicesOnly: false, anywhereIdleDays: 0 } }, deviceKeys: keys, notifier: { send: async () => undefined }, tunnel: { status: () => ({}) } } as unknown as KesherServices;
  const app = Fastify();
  registerRemoteAuth(app, () => s.config.remote.token, {}, undefined, {
    find: (k) => keys.find(k),
    seen: (d, a) => keys.seen(d as DeviceKey, a),
    devicesOnly: () => false,
    idleDays: () => 0,
    track: (i, req, res) => keys.track(i, req, res),
  });
  app.get("/api/test-ping", async () => ({ ok: true }));
  await remoteDeviceRoutes(app, s, keys, { list: () => [], clear: async () => undefined } as unknown as AccessLog);
  await pairRoutes(app, s);
  const lan = (auth?: string) => ({ host: "192.168.1.2:7420", ...(auth ? { authorization: `Bearer ${auth}` } : {}) });
  const phone = "192.168.1.50";
  const computer = { host: "127.0.0.1:7420" };

  assert.equal((await app.inject({ url: "/api/test-ping", remoteAddress: phone, headers: lan(oldKey) })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: `/api/remote/devices/${id}/revoke`, headers: computer })).statusCode, 200);
  // The old key and the old shared token are refused.
  assert.equal((await app.inject({ url: "/api/test-ping", remoteAddress: phone, headers: lan(oldKey) })).statusCode, 401);
  assert.equal((await app.inject({ url: "/api/test-ping", remoteAddress: phone, headers: lan("the-shared-token-123") })).statusCode, 401);

  // A new pairing request is marked as blocked, and nothing is handed out until the user allows it.
  const asked = await app.inject({ method: "POST", url: "/api/pair", remoteAddress: phone, headers: lan(), payload: { device: "Old phone" } });
  assert.equal(asked.statusCode, 200);
  const pid = (asked.json() as { id: string }).id;
  const waiting = await app.inject({ url: "/api/pair", headers: computer });
  assert.equal((waiting.json() as Array<{ blocked?: boolean }>)[0]?.blocked, true);
  assert.equal((await app.inject({ url: `/api/pair/${pid}`, remoteAddress: phone, headers: lan() })).json<{ state: string }>().state, "pending");
  assert.equal(devices.length, 0);

  // The user allows it: the phone gets a new key that works; the old one stays dead.
  assert.equal((await app.inject({ method: "POST", url: `/api/pair/${pid}`, headers: computer, payload: { allow: true } })).statusCode, 200);
  const got = (await app.inject({ url: `/api/pair/${pid}`, remoteAddress: phone, headers: lan() })).json<{ state: string; token: string }>();
  assert.equal(got.state, "allowed");
  assert.notEqual(got.token, oldKey);
  assert.equal((await app.inject({ url: "/api/test-ping", remoteAddress: phone, headers: lan(got.token) })).statusCode, 200);
  assert.equal((await app.inject({ url: "/api/test-ping", remoteAddress: phone, headers: lan(oldKey) })).statusCode, 401);
  await app.close();
});
