import { test } from "node:test";
import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import Fastify from "fastify";
import { forwardedByTunnel, localHost } from "./request-origin.js";
import { registerRemoteAuth } from "./auth.js";

/** The same allowlist the server installs in listen() (server.ts). */
const TRUSTED_HOSTS = new Set(
  Object.values(networkInterfaces())
    .flat()
    .filter((i): i is NonNullable<typeof i> => !!i && !i.internal)
    .map((i) => i.address.toLowerCase()),
);

function installTrustedHostGuard(app: Fastify.FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    if (forwardedByTunnel(request.headers)) return;
    const hostHeader = request.headers.host;
    if (hostHeader === undefined) return;
    const name = hostHeader.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
    if (!localHost(hostHeader) && !TRUSTED_HOSTS.has(name)) {
      await reply.code(403).send({ error: "Untrusted host" });
    }
  });
}

async function app() {
  const a = Fastify();
  installTrustedHostGuard(a);
  registerRemoteAuth(a, () => "secret-token-123", { verify: (k) => (k === "phone-key-1" ? { id: "phone", name: "Roee's phone" } : undefined) });
  a.get("/api/settings", async () => ({ ok: true }));
  await a.ready();
  return a;
}

test("trusted host guard: mismatched Host from the LAN is 403 even with a valid key; the paired phone succeeds", async () => {
  const a = await app();
  const lanIp = [...TRUSTED_HOSTS].find((ip) => ip.includes(".")) ?? "192.168.1.5";
  // An unauthorized LAN visitor with a mismatched Host: refused before the token check.
  const stranger = await a.inject({ url: "/api/settings", remoteAddress: "192.168.1.20", headers: { host: "evil.example:7420", authorization: "Bearer secret-token-123" } });
  assert.equal(stranger.statusCode, 403);
  assert.match(stranger.body, /Untrusted host/);
  // The same stranger even presenting the paired phone's device key: still 403 (the Host does not name this computer).
  const keyStranger = await a.inject({ url: "/api/settings", remoteAddress: "192.168.1.20", headers: { host: "evil.example:7420", authorization: "Bearer phone-key-1" } });
  assert.equal(keyStranger.statusCode, 403);
  // The paired phone on the LAN, addressing the computer by its own LAN IP: passes the guard, then the key check.
  const phone = await a.inject({ url: "/api/settings", remoteAddress: "192.168.1.20", headers: { host: `${lanIp}:7420`, authorization: "Bearer phone-key-1" } });
  assert.equal(phone.statusCode, 200);
  assert.deepEqual(phone.json(), { ok: true });
  // The paired phone by localhost (should not happen over LAN, but the guard allows this computer's names).
  const local = await a.inject({ url: "/api/settings", remoteAddress: "127.0.0.1", headers: { host: "localhost:7420" } });
  assert.equal(local.statusCode, 200);
  // Through the tunnel: the guard stays out, the token check decides.
  const tunnel = await a.inject({ url: "/api/settings", remoteAddress: "127.0.0.1", headers: { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7", authorization: "Bearer secret-token-123" } });
  assert.equal(tunnel.statusCode, 200);
  const tunnelNoToken = await a.inject({ url: "/api/settings", remoteAddress: "127.0.0.1", headers: { host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.7" } });
  assert.equal(tunnelNoToken.statusCode, 401);
  await a.close();
});
