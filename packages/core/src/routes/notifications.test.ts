import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { DeviceKey } from "../device-keys.js";
import { registerRemoteAuth } from "../auth.js";
import type { KesherServices } from "../services.js";
import { notificationRoutes } from "./notifications.js";

test("/api/phone-push is only for a paired device with its own key", async () => {
  const devices: DeviceKey[] = [];
  const key = `kd_test-phone-${"a".repeat(32)}`;
  devices.push({ id: "phone-1", name: "Test phone", hash: "h", createdAt: "2026-01-01T00:00:00.000Z" });
  const app = Fastify();
  // The real auth, so the request is recognized the way it would be on the server.
  registerRemoteAuth(app, () => "the-token-123", {}, undefined, {
    find: (k) => (k === key ? { id: "phone-1", name: "Test phone" } : undefined),
    seen: () => undefined,
    devicesOnly: () => false,
    idleDays: () => 0,
  });
  await notificationRoutes(app, { config: { remote: { devices } }, phonePush: { status: () => ({ seq: 3, pending: [] }) }, tunnel: { status: () => ({ url: "https://kesher.example" }) }, saveConfig: async () => undefined } as unknown as KesherServices);
  await app.ready();
  // A paired device, with its own key: allowed.
  const ok = await app.inject({ url: "/api/phone-push", remoteAddress: "203.0.113.7", headers: { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7", authorization: `Bearer ${key}` } });
  assert.equal(ok.statusCode, 200);
  assert.equal((ok.json() as { internet: string | null }).internet, "https://kesher.example");
  // The same request without the paired device's key (an ordinary browser with the shared token): refused.
  const bad = await app.inject({ url: "/api/phone-push", remoteAddress: "203.0.113.8", headers: { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.8", authorization: "Bearer the-token-123" } });
  assert.equal(bad.statusCode, 403);
  // …and one with a device key that is no longer paired is just a wrong key: refused too.
  const gone = await app.inject({ url: "/api/phone-push", remoteAddress: "203.0.113.9", headers: { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.9", authorization: "Bearer kd_a-key-that-was-removed" } });
  assert.equal(gone.statusCode, 401);
  await app.close();
});

test("What reaches the phone: nine category switches with defaults, saved from the PC and from a paired phone", async () => {
  const key = `kd_test-phone-${"b".repeat(32)}`;
  const devices: DeviceKey[] = [{ id: "phone-1", name: "Test phone", hash: "h", createdAt: "2026-01-01T00:00:00.000Z" }];
  const notifications = { ntfy: { enabled: true, server: "https://ntfy.sh", topic: "kesher-t" }, desktop: true, minSeconds: 60, includeText: false, waiting: true, categories: {} as Record<string, boolean> };
  let saves = 0;
  const app = Fastify();
  registerRemoteAuth(app, () => "the-token-123", {}, undefined, { find: (k) => (k === key ? { id: "phone-1", name: "Test phone" } : undefined), seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  await notificationRoutes(app, { config: { notifications, remote: { devices } }, notifier: { sent: [] }, saveConfig: async () => void saves++ } as unknown as KesherServices);
  await app.ready();
  const local = { host: "127.0.0.1:7420" };
  // Defaults: the board's split, 6 reach the phone, 3 stay quiet.
  const first = (await app.inject({ url: "/api/notifications", headers: local })).json() as { categories: Record<string, boolean> };
  assert.equal(Object.keys(first.categories).length, 9);
  assert.equal(first.categories.approvals, true);
  // `?limit=` is clamped to 1..20 (the phone digest asks for 20); junk falls back to 10.
  for (const q of ["limit=99", "limit=x", "limit=0"]) assert.equal((await app.inject({ url: `/api/notifications?${q}`, headers: local })).statusCode, 200);
  assert.equal(first.categories.quotas, false);
  // The PC turns quotas on; unknown ids and non-boolean values are ignored.
  const put = await app.inject({ method: "PUT", url: "/api/notifications", headers: local, payload: { categories: { quotas: true, evil: true, research: "no" } } });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(notifications.categories, { quotas: true });
  assert.equal((put.json() as { categories: Record<string, boolean> }).categories.research, true);
  // The paired phone can change a category too…
  const phone = { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7", authorization: `Bearer ${key}` };
  const fromPhone = await app.inject({ method: "PUT", url: "/api/notifications", remoteAddress: "203.0.113.7", headers: phone, payload: { categories: { research: false } } });
  assert.equal(fromPhone.statusCode, 200);
  assert.deepEqual(notifications.categories, { quotas: true, research: false });
  // …but still not turn phone notifications off as a whole.
  const off = await app.inject({ method: "PUT", url: "/api/notifications", remoteAddress: "203.0.113.7", headers: phone, payload: { ntfy: { enabled: false } } });
  assert.equal(off.statusCode, 403);
  assert.equal(saves, 2);
  await app.close();
});

test("watch test: the PC starts it, only the paired phone reports, and the steps follow the report", async () => {
  const key = `kd_test-phone-${"c".repeat(32)}`;
  const devices: DeviceKey[] = [{ id: "phone-1", name: "Test phone", hash: "h", createdAt: "2026-01-01T00:00:00.000Z" }];
  const asked: Array<{ ref: string; probe?: string }> = [];
  const app = Fastify();
  registerRemoteAuth(app, () => "the-token-123", {}, undefined, { find: (k) => (k === key ? { id: "phone-1", name: "Test phone" } : undefined), seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  const notifier = { sent: [], lang: () => "en", ask: async (a: { ref: string; probe?: string }) => (asked.push(a), ["app"]) };
  await notificationRoutes(app, { config: { notifications: {}, remote: { devices } }, notifier, saveConfig: async () => undefined } as unknown as KesherServices);
  await app.ready();
  const local = { host: "127.0.0.1:7420" };
  const started = (await app.inject({ method: "POST", url: "/api/notifications/watch-test", headers: local, payload: { delay: 0 } })).json() as { id: string };
  assert.match(started.id, /^watchtest-[0-9a-f]{12}$/);
  assert.equal(asked[0]!.probe, started.id, "the ask carries the id the phone reports under");
  const step = async () => (await app.inject({ url: `/api/notifications/watch-test/${started.id}`, headers: local })).json() as { phone: { code: string }; bridged: { code: string } };
  assert.equal((await step()).phone.code, "app");
  assert.equal((await step()).bridged.code, "waiting");
  const phone = { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7", authorization: `Bearer ${key}` };
  const report = (headers: Record<string, string>, id: string) => app.inject({ method: "POST", url: "/api/phone-push/report", remoteAddress: headers.authorization ? "203.0.113.7" : "127.0.0.1", headers, payload: { id, shown: true, permission: true, route: "bridge", watches: 1 } });
  assert.equal((await report({ host: "127.0.0.1:7420" }, started.id)).statusCode, 403, "the computer itself is not the phone");
  assert.equal((await report(phone, "watchtest-unknown")).statusCode, 404);
  assert.equal((await report(phone, "chat-1")).statusCode, 404, "only test ids");
  assert.equal((await report(phone, started.id)).statusCode, 200);
  assert.equal((await step()).bridged.code, "bridged");
  assert.equal((await app.inject({ url: "/api/notifications/watch-test/watchtest-nope", headers: local })).statusCode, 404);
  await app.close();
});
