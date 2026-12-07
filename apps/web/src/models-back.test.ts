import { test } from "node:test";
import assert from "node:assert/strict";
import { gameNowLine, modelsBackLine, showModelsBack } from "./models-back";

test("models back: the words name up to two models, Hebrew and English; a closed line stays closed until the next game", () => {
  assert.equal(modelsBackLine({ at: 1, models: ["Qwen3.8", "ComfyUI", "x"] }, false), "✓ The game closed: the models are back (Qwen3.8, ComfyUI) and local work goes on");
  assert.match(modelsBackLine({ at: 1, models: [] }, true), /המודלים על המעבד/);
  assert.equal(showModelsBack(undefined, undefined), false);
  assert.equal(showModelsBack({ at: 5, models: [] }, 5), false);
  assert.equal(showModelsBack({ at: 6, models: [] }, 5), true);
});

test("the game line: the server's own message in the chat's language", () => {
  const game = { active: true, apps: ["GTA5"], since: 1, blocksLocal: true, message: { he: "משחק פועל (GTA5)", en: "A game is running (GTA5)" } };
  assert.equal(gameNowLine(game, true), "משחק פועל (GTA5)");
  assert.equal(gameNowLine(game, false), "A game is running (GTA5)");
});
