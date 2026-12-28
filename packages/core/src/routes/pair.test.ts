import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { DeviceKeys, type BlockedDevice, type DeviceKey } from "../device-keys.js";
import { registerRemoteAuth } from "../auth.js";
import type { KesherServices } from "../services.js";
import { pairRoutes } from "./pair.js";

test("A revoked device's old key is refused everywhere; it gets a new key only after the user allows its pairing; others keep working", async () => {
  const devices: DeviceKey[] = [];
  const blocked: BlockedDevice[] = [];
  const keys = new DeviceKeys(() => devices, async () => undefined, () => blocked);
  const phoneKey = await keys.issue("Test phone");
  const laptopKey = await keys.issue("Laptop");
  const phoneId = devices.find((d) => d.name === "Test phone")!.id;
  const s = { config: { port: 7420, remote: { enabled: true, token: "shared-token-123", devices, blocked, anywhereDevicesOnly: true, anywhereIdleDays: 0 } }, deviceKeys: keys } as unknown as KesherServices;
  const app = Fastify();
  registerRemoteAuth(app, () => s.config.remote.token, {}, undefined, {
    find: (k) => keys.find(k),
    seen: (d, a) => keys.seen(d as DeviceKey, a),
    devicesOnly: () => true,
    idleDays: () => 0,
    track: (i, req, res) => keys.track(i, req, res),
  });
  app.get("/api/test-ping", async () => ({ ok: true }));
  await pairRoutes(app, s);
  const outside = (auth: string) => ({ host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7", authorization: `Bearer ${auth}` });
  const ping = async (key: string) => (await app.inject({ url: "/api/test-ping", remoteAddress: "203.0.113.7", headers: outside(key) })).statusCode;

  assert.equal(await ping(phoneKey), 200);
  assert.equal(await ping(laptopKey), 200);
  assert.ok(await keys.revoke(phoneId));
  assert.equal(await ping(phoneKey), 401);
  assert.equal(await ping(laptopKey), 200);

  // On the home network the revoked phone asks to pair again: it waits, flagged, and gets no token by itself.
  const asked = await app.inject({ method: "POST", url: "/api/pair", remoteAddress: "192.168.1.20", payload: { device: "Test phone" } });
  assert.equal(asked.statusCode, 200);
  const { id } = asked.json() as { id: string };
  const waiting = await app.inject({ url: `/api/pair/${id}`, remoteAddress: "192.168.1.20" });
  assert.deepEqual(waiting.json(), { state: "pending" });
  const local = { host: "127.0.0.1:7420" };
  const list = (await app.inject({ url: "/api/pair", headers: local })).json() as { blocked?: boolean }[];
  assert.equal(list[0]?.blocked, true);
  // Another address cannot collect the token, and the phone cannot allow itself.
  assert.equal((await app.inject({ url: `/api/pair/${id}`, remoteAddress: "192.168.1.99" })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: `/api/pair/${id}`, remoteAddress: "192.168.1.20", payload: { allow: true } })).statusCode, 403);
  assert.equal(await ping(phoneKey), 401);

  // The user allows it on the computer: a new key (not the old one) opens things.
  assert.equal((await app.inject({ method: "POST", url: `/api/pair/${id}`, headers: local, payload: { allow: true } })).statusCode, 200);
  const got = (await app.inject({ url: `/api/pair/${id}`, remoteAddress: "192.168.1.20" })).json() as { token: string };
  assert.notEqual(got.token, phoneKey);
  assert.equal(await ping(got.token), 200);
  assert.equal(await ping(phoneKey), 401);
  assert.equal(await ping(laptopKey), 200);
  await app.close();
});
