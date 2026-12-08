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

test("the why line names the program and the number that tripped the rule, in both languages", async () => {
  const { whyGameLine } = await import("./models-back");
  assert.equal(whyGameLine([], false), "");
  assert.equal(whyGameLine([{ app: "GTA5", kind: "gpu", value: 72, limit: 30, vramMb: 2100 }], false), "GTA5: graphics card 72% (limit 30%), video memory 2100 MB");
  assert.equal(whyGameLine([{ app: "GTA5", kind: "gpu", value: 72, limit: 60, vramMb: 0 }], false), "GTA5: graphics card 72% (limit 60%), video memory not reported");
  assert.equal(whyGameLine([{ app: "sim", kind: "cpu", value: 55, limit: 40, seconds: 61 }], false), "sim: processor 55% (limit 40%) for 61 s");
  assert.match(whyGameLine([{ app: "sim", kind: "ram", value: 7.5, limit: 6 }], true), /זיכרון 7.5 GB \(סף 6 GB\)/);
  assert.equal(whyGameLine([{ app: "a", kind: "game" }, { app: "b", kind: "fullscreen" }, { app: "c", kind: "list" }], false).split(" · ").length, 2, "two programs at most");
});
