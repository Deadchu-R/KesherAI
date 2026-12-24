import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { ProviderRegistry, type ModelListing } from "@kesher/providers";
import { FREE_POOL_PROVIDER } from "../free-cloud.js";
import type { KesherServices } from "../services.js";
import { modelRoutes } from "./models.js";

test("GET /api/models caches remote catalogs and reflects connection and enablement changes on the next call", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const registry = new ProviderRegistry();
  const disabled: string[] = [];
  let connected = true;
  let cloudModel = "original";
  registry.registerFactory({
    type: "test",
    displayName: "Test",
    categories: ["chat"],
    create: ({ id }) => ({
      id, name: id, location: "cloud", capabilities: { chat: true },
      checkHealth: async () => true,
      listModels: async () => {
        if ((id === "copilot" && !connected) || (id === FREE_POOL_PROVIDER && disabled.includes("fc-test"))) return [];
        const model = id === "fc-test" ? cloudModel : "current";
        return [{ id: `${id}/${model}`, providerId: id, providerModelId: model, name: model, category: "chat", location: "cloud" }];
      },
    }),
  });
  for (const id of ["fc-test", "copilot", FREE_POOL_PROVIDER]) registry.add({ id, type: "test" });
  await modelRoutes(app, { registry, paths: { root: "." }, config: { freeCloud: { disabled } } } as unknown as KesherServices);
  const models = async () => {
    const response = await app.inject({ method: "GET", url: "/api/models" });
    assert.equal(response.statusCode, 200);
    return response.json<ModelListing>().models.map((m) => m.id).sort();
  };
  const all = ["copilot/current", "fc-test/original", `${FREE_POOL_PROVIDER}/current`];

  assert.deepEqual(await models(), all);
  cloudModel = "updated";
  assert.deepEqual(await models(), all);
  connected = false;
  assert.deepEqual(await models(), all.slice(1));
  disabled.push("fc-test");
  assert.deepEqual(await models(), []);
  disabled.pop();
  assert.deepEqual(await models(), all.slice(1));
  registry.add({ id: "fc-test", type: "test", name: "Changed settings" });
  assert.deepEqual(await models(), ["fc-test/updated", `${FREE_POOL_PROVIDER}/current`]);
});
