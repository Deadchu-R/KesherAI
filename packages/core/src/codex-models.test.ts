import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCodexModels } from "./codex-models.js";

test("Codex's saved model list: listed models only, hidden and broken ones left out", () => {
  const text = JSON.stringify({ models: [{ slug: "gpt-6.2-sol", display_name: "Sol 6.2", visibility: "list" }, { slug: "secret-one", visibility: "hide" }, { slug: "bad id" }, { slug: "gpt-6-luna" }] });
  assert.deepEqual(parseCodexModels(text), [{ id: "gpt-6.2-sol", name: "Sol 6.2" }, { id: "gpt-6-luna", name: "gpt-6-luna" }]);
  assert.deepEqual(parseCodexModels("not json"), []);
  assert.deepEqual(parseCodexModels("null"), []);
});
