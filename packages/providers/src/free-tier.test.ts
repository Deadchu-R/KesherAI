import { test } from "node:test";
import assert from "node:assert/strict";
import { filterToolsForFreeTier, freeTierSafeModeOn, isGemini3Plus, isPaidOnlyModel } from "./free-tier.js";

test("freeTierSafeModeOn reads only an exact true", () => {
  assert.equal(freeTierSafeModeOn({ freeTierSafeMode: true }), true);
  assert.equal(freeTierSafeModeOn({ freeTierSafeMode: false }), false);
  assert.equal(freeTierSafeModeOn({ freeTierSafeMode: "yes" }), false);
  assert.equal(freeTierSafeModeOn(undefined), false);
});

test("Gemini 3+/4 models are paid-only; Flash previews stay free", () => {
  assert.equal(isGemini3Plus("gemini-3-flash-preview"), true);
  assert.equal(isGemini3Plus("gemini-4-pro"), true);
  assert.equal(isGemini3Plus("gemini-2.5-flash"), false);
  assert.equal(isPaidOnlyModel("gemini-3-flash-preview"), true);
  assert.equal(isPaidOnlyModel("gemini-4-pro"), true);
  assert.equal(isPaidOnlyModel("gemini-2.5-flash-preview"), false);
  assert.equal(isPaidOnlyModel("gemini-2.5-flash-lite"), false);
  assert.equal(isPaidOnlyModel("gemini-2.5-pro"), true);
  assert.equal(isPaidOnlyModel("gemini-2.5-flash"), false);
});

test("filterToolsForFreeTier strips grounding tools only on Gemini 3+/4", () => {
  const tools = [{ name: "google_search" }, { name: "google_maps" }, { name: "read_file" }];
  assert.deepEqual(filterToolsForFreeTier(tools, "gemini-3-flash-preview").map((t) => t.name), ["read_file"]);
  assert.deepEqual(filterToolsForFreeTier(tools, "gemini-2.5-flash"), tools);
  assert.deepEqual(filterToolsForFreeTier(tools, "claude-sonnet"), tools);
});
