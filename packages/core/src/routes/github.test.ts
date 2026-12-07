import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { githubRoutes } from "./github.js";

test("POST /api/github/clone: one clone at a time, the next waits for it (security scan 07.12, round 2)", async () => {
  let release!: (list: Array<{ name: string; private: boolean }>) => void;
  const slowList = new Promise<Array<{ name: string; private: boolean }>>((r) => (release = r));
  const github = { connected: true, repoList: () => slowList, pushToken: () => undefined, status: () => ({ via: "device" }) };
  const app = Fastify();
  await githubRoutes(app, { github } as unknown as KesherServices);
  const ask = () => app.inject({ method: "POST", url: "/api/github/clone", headers: { host: "127.0.0.1:7420" }, payload: { repo: "someone/project" } });

  const first = ask();
  // Let the first request reach the account check (where it waits).
  await new Promise((r) => setImmediate(r));
  const second = await ask();
  assert.equal(second.statusCode, 409);

  // The first ends (this account does not reach the repository, so git never runs); the guard is free again.
  release([]);
  assert.equal((await first).statusCode, 400);
  const third = ask();
  assert.equal((await third).statusCode, 400);
  await app.close();
});
