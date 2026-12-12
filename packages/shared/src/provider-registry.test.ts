import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PROVIDER_REGISTRY,
  ProviderRegistrySchema,
  resolveRoutePrivacy,
  routeAllowedForWorkspace,
} from "./provider-registry.js";
import { TRAINING_RULES } from "./training-risk.js";
import type { WorkspaceConfidentiality } from "./models.js";

const PRIVATE_LEVELS: readonly WorkspaceConfidentiality[] = ["Private", "Proprietary"];

/** A route whose terms allow training on prompts (nvidia-nim is marked that way in training-risk.ts). */
const TRAINING_ROUTE = { providerId: "nvidia-nim", providerModelId: "meta/llama-3.1-70b-instruct" };

/** A route that never leaves this machine. */
const LOCAL_ROUTE = { providerId: "lmstudio", providerModelId: "qwen3-8b" };

describe("provider registry schema", () => {
  it("parses the built-in registry, with unique provider ids", () => {
    const parsed = ProviderRegistrySchema.parse(PROVIDER_REGISTRY);
    assert.ok(parsed.length >= 15, `expected at least 15 providers, got ${parsed.length}`);
    const ids = parsed.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate provider ids: ${ids.join(", ")}`);
  });

  it("marks every local and server provider as not training", () => {
    for (const p of ProviderRegistrySchema.parse(PROVIDER_REGISTRY)) {
      if (p.location === "cloud") continue;
      assert.equal(p.privacy?.trainsOnData, false, `${p.id} should not train on prompts`);
    }
  });

  it("carries every training-risk connection, with the same verdict", () => {
    for (const rule of TRAINING_RULES) {
      const entry = PROVIDER_REGISTRY.find((p) => p.id === rule.connection);
      assert.ok(entry, `${rule.connection} is missing from the registry`);
      if (rule.models) {
        const model = entry.models[0];
        assert.ok(model, `${rule.connection} should carry its scoped models`);
        assert.equal(model.privacy.trainsOnData, true, `${rule.connection} should train for its scoped models`);
        assert.equal(entry.privacy?.trainsOnData, false, `${rule.connection} should not train for other models`);
        assert.equal(
          model.id instanceof RegExp ? model.id.source : undefined,
          rule.models.source,
          `${rule.connection} should keep the rule's own pattern`,
        );
      } else {
        assert.equal(entry.privacy?.trainsOnData, true, `${rule.connection} should be marked as training`);
      }
    }
  });

  it("leaves cloud providers with no terms on file without privacy facts", () => {
    const entry = PROVIDER_REGISTRY.find((p) => p.id === "anthropic");
    assert.ok(entry, "anthropic should be listed");
    assert.equal(entry.privacy, undefined);
  });
});

describe("routeAllowedForWorkspace", () => {
  for (const level of PRIVATE_LEVELS) {
    it(`blocks a trains_on_data=true route on a ${level} workspace`, () => {
      const r = routeAllowedForWorkspace(PROVIDER_REGISTRY, TRAINING_ROUTE, level);
      assert.equal(r.ok, false);
      assert.match(r.why ?? "", /train/i);
    });

    it(`allows a route that does not train on a ${level} workspace`, () => {
      const r = routeAllowedForWorkspace(PROVIDER_REGISTRY, LOCAL_ROUTE, level);
      assert.equal(r.ok, true, r.why);
    });

    it(`blocks a route whose privacy is unknown on a ${level} workspace`, () => {
      const r = routeAllowedForWorkspace(PROVIDER_REGISTRY, { providerId: "anthropic", providerModelId: "claude" }, level);
      assert.equal(r.ok, false);
      assert.match(r.why ?? "", /privacy metadata/i);
    });

    it(`blocks a provider outside the registry on a ${level} workspace`, () => {
      const r = routeAllowedForWorkspace(PROVIDER_REGISTRY, { providerId: "not-a-provider", providerModelId: "x" }, level);
      assert.equal(r.ok, false);
      assert.match(r.why ?? "", /registry/i);
    });

    it(`applies the model-level override on a ${level} workspace`, () => {
      const free = routeAllowedForWorkspace(
        PROVIDER_REGISTRY,
        { providerId: "opencode-go", providerModelId: "beam-contributor-free" },
        level,
      );
      assert.equal(free.ok, false, "the contributor-free models train");
      const paid = routeAllowedForWorkspace(
        PROVIDER_REGISTRY,
        { providerId: "opencode-go", providerModelId: "mimo-v2.6-flash" },
        level,
      );
      assert.equal(paid.ok, true, paid.why);
    });
  }

  for (const level of ["Public", "Internal"] as const) {
    it(`does not restrict routes on a ${level} workspace`, () => {
      assert.equal(routeAllowedForWorkspace(PROVIDER_REGISTRY, TRAINING_ROUTE, level).ok, true);
      assert.equal(routeAllowedForWorkspace(PROVIDER_REGISTRY, { providerId: "nope", providerModelId: "x" }, level).ok, true);
    });
  }

  it("resolves a route's posture from the model override, else the provider", () => {
    assert.equal(resolveRoutePrivacy(PROVIDER_REGISTRY, TRAINING_ROUTE)?.trainsOnData, true);
    assert.equal(resolveRoutePrivacy(PROVIDER_REGISTRY, LOCAL_ROUTE)?.trainsOnData, false);
    assert.equal(
      resolveRoutePrivacy(PROVIDER_REGISTRY, { providerId: "opencode-go", providerModelId: "beam-contributor-free" })
        ?.trainsOnData,
      true,
    );
    assert.equal(resolveRoutePrivacy(PROVIDER_REGISTRY, { providerId: "missing", providerModelId: "x" }), undefined);
  });
});
