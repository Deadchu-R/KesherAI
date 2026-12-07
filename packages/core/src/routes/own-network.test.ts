import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { getOwnTailnet, OpenAICompatibleProvider, ProviderRegistry } from "@kesher/providers";
import { privacyRoutes } from "./privacy.js";
import type { KesherServices } from "../services.js";

test("/api/own-network: saves a valid tailnet, refuses a bad one, keeps the privacy mode, relabels a ts.net connection (made-up names)", async () => {
  const registry = new ProviderRegistry();
  registry.registerFactory({ type: "openai-compatible", displayName: "OpenAI-compatible", categories: ["chat"], create: (c) => new OpenAICompatibleProvider(c) });
  registry.add({ id: "box", type: "openai-compatible", name: "Box", baseUrl: "http://box.tail1234.ts.net:1234/v1" });
  let saves = 0;
  const s = { config: { privacy: { mode: "auto-hide", neverSend: ["x1"] } }, saveConfig: async () => void saves++, registry } as unknown as KesherServices;
  const app = Fastify();
  privacyRoutes(app, s);
  try {
    assert.equal(registry.get("box")!.location, "cloud");
    const bad = await app.inject({ method: "PUT", url: "/api/own-network", payload: { tailnet: "evil.com" } });
    assert.equal(bad.statusCode, 400);
    assert.equal(saves, 0);
    const ok = await app.inject({ method: "PUT", url: "/api/own-network", payload: { tailnet: "https://pc.Tail1234.ts.net/" } });
    assert.deepEqual(ok.json(), { tailnet: "tail1234.ts.net" });
    assert.equal(getOwnTailnet(), "tail1234.ts.net");
    assert.equal(registry.get("box")!.location, "server");
    assert.deepEqual((await app.inject({ url: "/api/own-network" })).json(), { tailnet: "tail1234.ts.net" });
    // Saving the privacy mode does not drop the tailnet.
    await app.inject({ method: "PUT", url: "/api/privacy", payload: { mode: "ask" } });
    assert.equal((s.config.privacy as { ownTailnet?: string }).ownTailnet, "tail1234.ts.net");
    const cleared = await app.inject({ method: "PUT", url: "/api/own-network", payload: { tailnet: "" } });
    assert.deepEqual(cleared.json(), { tailnet: "" });
    assert.equal(registry.get("box")!.location, "cloud");
  } finally {
    await app.close();
  }
});
