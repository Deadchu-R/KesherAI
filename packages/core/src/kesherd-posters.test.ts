import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { civitaiRoutes } from "./routes/civitai.js";
import type { KesherServices } from "./services.js";

/** A fake kesherd that keeps what it was asked; the search and picture routes pass its answers on. */
test("CivitAI's search and pictures come from kesherd only while it is on; the key goes only to it", async (t) => {
  const seen: Array<{ url: string; key: string | undefined }> = [];
  const kesherd = Fastify();
  t.after(() => kesherd.close());
  kesherd.get("/v1/version", async () => ({ name: "kesherd", version: "0.1.0" }));
  kesherd.get("/v1/health", async () => ({ ok: true }));
  kesherd.get("/api/civitai/loras", async (req) => {
    seen.push({ url: req.url, key: req.headers["x-kesher-civitai-key"] as string | undefined });
    return { loras: ["from kesherd"] };
  });
  kesherd.get("/api/civitai/image", async (_req, reply) => reply.type("image/png").send(Buffer.from("PNG")));
  const url = await kesherd.listen({ port: 0, host: "127.0.0.1" });

  const config = { civitai: { token: "k+y" }, kesherd: { enabled: true, url, token: "t" } };
  const services = { config, paths: { root: "/nowhere" } } as unknown as KesherServices;
  process.env.KESHERD_TOKEN = "t";
  t.after(() => delete process.env.KESHERD_TOKEN);
  const app = Fastify();
  t.after(() => app.close());
  await civitaiRoutes(app, services);

  const found = await app.inject("/api/civitai/loras?q=a");
  assert.deepEqual(found.json(), { loras: ["from kesherd"] });
  assert.deepEqual(seen, [{ url: "/api/civitai/loras?q=a", key: "k%2By" }]);
  const picture = await app.inject("/api/civitai/image?url=https%3A%2F%2Fimage.civitai.com%2Fa.png");
  assert.equal(picture.body, "PNG");
  assert.equal(picture.headers["cache-control"], "max-age=86400");

  // Off (the default): kesherd is not asked, and the route refuses another host itself.
  config.kesherd.enabled = false;
  assert.equal((await app.inject("/api/civitai/image?url=https%3A%2F%2Fevil.example%2Fa.png")).statusCode, 400);
  assert.equal(seen.length, 1);
});
