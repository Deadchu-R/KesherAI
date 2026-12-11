import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PROVIDER_CATALOG, routeAllowed, routeBlockReason, modelCatalogOf, providerCatalogOf } from "./provider-policy-catalog.js";

describe("provider-policy-catalog", () => {
  it("lists every declared provider with privacy, region, context, tools and tier metadata", () => {
    assert.ok(PROVIDER_CATALOG.length > 0, "catalog is not empty");
    for (const p of PROVIDER_CATALOG) {
      assert.ok(p.id, "provider has id");
      assert.ok(p.name, "provider has name");
      assert.equal(typeof p.trainsOnData, "boolean", `${p.id} trainsOnData is boolean`);
      assert.ok(["us", "eu", "il", "cn", "global", "local"].includes(p.region), `${p.id} has valid region`);
      assert.ok(p.models.length > 0, `${p.id} has at least one model`);
      for (const m of p.models) {
        assert.ok(m.id.startsWith(`${p.id}/`), `${m.id} is namespaced under ${p.id}`);
        assert.ok(m.capabilities.length > 0, `${m.id} declares capabilities`);
        assert.ok(m.contextTokens > 0, `${m.id} has positive context window`);
        assert.ok(["free", "paid", "relay", "local"].includes(m.tier), `${m.id} has valid tier`);
        assert.equal(typeof m.tools, "boolean", `${m.id} tools flag is boolean`);
      }
    }
  });

  it("blocks trainsOnData=true routes on Private and Proprietary workspaces", () => {
    const trainingModel = PROVIDER_CATALOG.find((p) => p.trainsOnData)?.models[0]?.id;
    assert.ok(trainingModel, "at least one training provider exists in the catalog");
    assert.equal(routeAllowed(trainingModel, "Private"), false, "Private blocks training route");
    assert.equal(routeAllowed(trainingModel, "Proprietary"), false, "Proprietary blocks training route");
    assert.ok(routeBlockReason(trainingModel, "Private")?.includes("train"), "block reason mentions training");
  });

  it("allows all routes on Public and Internal workspaces", () => {
    const trainingModel = PROVIDER_CATALOG.find((p) => p.trainsOnData)?.models[0]?.id;
    assert.ok(trainingModel);
    assert.equal(routeAllowed(trainingModel, "Public"), true);
    assert.equal(routeAllowed(trainingModel, "Internal"), true);
    assert.equal(routeBlockReason(trainingModel, "Public"), undefined);
  });

  it("respects model-level trainsOnData override", () => {
    const override = modelCatalogOf("opencode-go/contributor-free");
    assert.ok(override, "contributor-free entry exists");
    assert.equal(override.model.trainsOnData, true, "model explicitly trains");
    assert.equal(routeAllowed("opencode-go/contributor-free", "Private"), false);
  });

  it("does not block unknown model ids (legacy behaviour)", () => {
    assert.equal(routeAllowed("unknown-provider/some-model", "Private"), true);
    assert.equal(routeBlockReason("unknown-provider/some-model", "Private"), undefined);
  });

  it("lookup helpers return consistent entries", () => {
    const first = PROVIDER_CATALOG[0];
    assert.equal(providerCatalogOf(first.id), first);
    const m = first.models[0];
    const found = modelCatalogOf(m.id);
    assert.ok(found);
    assert.equal(found.provider, first);
    assert.equal(found.model, m);
  });
});