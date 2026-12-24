import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerRemoteAuth } from "./auth.js";
import { partsRoutes } from "./routes/parts.js";

test("Figma comment: this computer and a paired phone may write; guests, connector keys, the shared token and strangers may not", async () => {
  const app = Fastify();
  const keys: Record<string, { id: string; name: string; scope?: string }> = {
    kd_phone: { id: "1", name: "Phone" },
    kd_guest: { id: "2", name: "Guest", scope: "project:p1" },
    kd_mcp: { id: "3", name: "Connector", scope: "mcp" },
  };
  registerRemoteAuth(app, () => "shared-token-123", {}, undefined, { find: (k) => (k ? keys[k] : undefined), seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  // No Figma token saved: an allowed writer gets 400 ("Connect Figma first"), so nothing leaves the computer.
  await partsRoutes(app, { config: { figma: {} } } as unknown as Parameters<typeof partsRoutes>[1]);
  const post = async (key?: string, remoteAddress = "192.168.1.20") =>
    (await app.inject({ method: "POST", url: "/api/figma/comment", remoteAddress, headers: { host: remoteAddress === "127.0.0.1" ? "localhost" : "192.168.1.2:7860", ...(key ? { authorization: `Bearer ${key}` } : {}) }, payload: { link: "https://www.figma.com/design/abcdefghij/x", message: "hi" } })).statusCode;
  assert.equal(await post(undefined, "127.0.0.1"), 400);
  assert.equal(await post("kd_phone"), 400);
  assert.equal(await post("kd_guest"), 403);
  assert.equal(await post("kd_mcp"), 403);
  assert.equal(await post("shared-token-123"), 403);
  assert.equal(await post("kd_revoked"), 401);
  assert.equal(await post(), 401);
  await app.close();
});
