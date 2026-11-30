import { test } from "node:test";
import assert from "node:assert/strict";
import { modelsBackLine, showModelsBack } from "./models-back";

test("models back: the words name up to two models, Hebrew and English; a closed line stays closed until the next game", () => {
  assert.equal(modelsBackLine({ at: 1, models: ["Qwen3.8", "ComfyUI", "x"] }, false), "✓ The game closed: the models are back (Qwen3.8, ComfyUI) and local work goes on");
  assert.match(modelsBackLine({ at: 1, models: [] }, true), /המודלים על המעבד/);
  assert.equal(showModelsBack(undefined, undefined), false);
  assert.equal(showModelsBack({ at: 5, models: [] }, 5), false);
  assert.equal(showModelsBack({ at: 6, models: [] }, 5), true);
});
