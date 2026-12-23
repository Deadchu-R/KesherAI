import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { HubClient } from "../hub-client.js";
import { hubRoutes } from "./hub.js";

test("PUT /api/hub: sending the provider keys to phones is turned on only on the computer; off from anywhere", async () => {
  const set: boolean[] = [];
  const app = Fastify();
  await hubRoutes(app, { setSendProviders: async (on: boolean) => void set.push(on), status: () => ({}) } as unknown as HubClient);
  const put = (sendProviders: boolean, remoteAddress: string) => app.inject({ method: "PUT", url: "/api/hub", payload: { sendProviders }, remoteAddress });
  assert.equal((await put(true, "10.0.0.9")).statusCode, 403);
  assert.deepEqual(set, []);
  assert.equal((await put(false, "10.0.0.9")).statusCode, 200);
  assert.equal((await put(true, "127.0.0.1")).statusCode, 200);
  assert.deepEqual(set, [false, true]);
  await app.close();
});
