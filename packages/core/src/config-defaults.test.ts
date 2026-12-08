import assert from "node:assert/strict";
import { test } from "node:test";
import { KesherConfigSchema } from "./config.js";

test("debate: off by default, the critic is 'auto' (a loaded model of another family, else the chat's own)", () => {
  const c = KesherConfigSchema.parse({});
  assert.equal(c.debate.on, false);
  assert.equal(c.debate.model, "auto");
});

test("the starter model downloads by itself only after the user sets a size (engines.autoModelGb)", () => {
  assert.equal(KesherConfigSchema.parse({}).engines.autoModelGb, undefined);
  assert.equal(KesherConfigSchema.parse({ engines: { autoModelGb: 8 } }).engines.autoModelGb, 8);
});
