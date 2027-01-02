import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { inboxRoutes } from "./inbox.js";
import { selfWorkRoutes } from "./self-work.js";

const PHONE = "192.168.1.20";
const ID = "ask-00000001";

test("a phone's yes to a high-risk self-work step is refused when the setting says so", async () => {
  const answered: string[] = [];
  const events = [{ type: "approval_request", requestId: ID, name: "run_command", input: { command: "git push --force" }, preview: "", reason: "This command rewrites history, so it always needs your approval." }];
  const session = { events, approve: (_: string, decision: string) => (answered.push(decision), true) };
  const config = { blockHighRiskPhone: true };

  const worker = Fastify();
  await selfWorkRoutes(worker, { config, paths: { root: "." }, worker: { version: "1" }, selfWork: { current: { convId: "c" } }, conversations: { open: async () => ({ session }) } } as unknown as KesherServices);
  const url = await worker.listen({ port: 0, host: "127.0.0.1" });
  const main = Fastify();
  const services = { config, paths: { root: "." }, workerHost: { url: () => url, ensure: async () => url }, conversations: {} } as unknown as KesherServices;
  await selfWorkRoutes(main, services);
  await inboxRoutes(main, services);

  const post = (path: string, decision: string, remoteAddress: string) => main.inject({ method: "POST", url: path, remoteAddress, payload: { kind: "self-work", requestId: ID, decision } });
  try {
    for (const path of ["/api/inbox/answer", "/api/self-work/approve"]) {
      assert.equal((await post(path, "allow", PHONE)).statusCode, 403, path);
    }
    assert.deepEqual(answered, []);
    assert.equal((await post("/api/inbox/answer", "deny", PHONE)).statusCode, 200);
    assert.equal((await post("/api/self-work/approve", "allow", "127.0.0.1")).statusCode, 200);
    assert.deepEqual(answered, ["deny", "allow"]);
  } finally {
    await main.close();
    await worker.close();
  }
});
