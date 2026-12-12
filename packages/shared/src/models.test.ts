import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { modelAllowedForWorkspace, type ModelInfo, type WorkspaceConfidentiality } from "./models.js";

function model(id: string, trainsOnData?: boolean): Pick<ModelInfo, "id" | "privacy"> {
  return trainsOnData === undefined ? { id } : { id, privacy: { trainsOnData } };
}

describe("modelAllowedForWorkspace", () => {
  const levels: readonly WorkspaceConfidentiality[] = ["Public", "Internal", "Private", "Proprietary"];

  for (const level of levels) {
    it(`allows any model for ${level} when confidentiality is not restrictive`, () => {
      if (level === "Private" || level === "Proprietary") return;
      assert.equal(modelAllowedForWorkspace(model("x/y", true), level).ok, true);
      assert.equal(modelAllowedForWorkspace(model("x/y", false), level).ok, true);
      assert.equal(modelAllowedForWorkspace(model("x/y"), level).ok, true);
    });
  }

  for (const level of ["Private", "Proprietary"] as const) {
    it(`blocks trainsOnData=true for ${level} workspace`, () => {
      const r = modelAllowedForWorkspace(model("mistral/small", true), level);
      assert.equal(r.ok, false);
      assert.match(r.why ?? "", /trains on data/i);
      assert.match(r.why ?? "", new RegExp(level));
    });

    it(`allows trainsOnData=false for ${level} workspace`, () => {
      assert.equal(modelAllowedForWorkspace(model("groq/llama3", false), level).ok, true);
    });

    it(`refuses models with no privacy metadata for ${level} workspace`, () => {
      const r = modelAllowedForWorkspace(model("unknown/model"), level);
      assert.equal(r.ok, false);
      assert.match(r.why ?? "", /no privacy metadata/i);
    });
  }
});