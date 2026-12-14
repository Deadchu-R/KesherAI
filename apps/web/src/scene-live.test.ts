import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAME_LONG_EDGE,
  frameDownscale,
  imageCostText,
  imageTokens,
  liveViewDefault,
  logStepImages,
  modelSeesDefault,
  stepBudget,
  stepImages,
  tokenProvider,
} from "./scene-live";

test("downscale: the long edge is capped at 1024 and the proportions are kept", () => {
  const d = frameDownscale(1920, 1080);
  assert.equal(Math.max(d.w, d.h), FRAME_LONG_EDGE);
  assert.equal(d.w, 1024);
  assert.equal(d.h, 576);
  // A portrait frame flips: the height is the long edge.
  assert.deepEqual(frameDownscale(768, 1024), { w: 768, h: 1024 });
  // A frame already inside the cap is untouched, and an empty frame is empty.
  assert.deepEqual(frameDownscale(800, 600), { w: 800, h: 600 });
  assert.deepEqual(frameDownscale(0, 0), { w: 0, h: 0 });
});

test("token estimate: Anthropic ≈ w*h/750", () => {
  assert.equal(tokenProvider("anthropic/claude-sonnet-4-5"), "anthropic");
  assert.equal(imageTokens("anthropic", { w: 1024, h: 768 }), Math.ceil((1024 * 768) / 750));
  assert.equal(imageTokens("anthropic", { w: 1024, h: 768 }), 1049);
});

test("token estimate: Gemini 258 per 768 px tile, a flat 258 at ≤384 px", () => {
  assert.equal(tokenProvider("gemini/gemini-2.5-pro"), "gemini");
  assert.equal(imageTokens("gemini", { w: 384, h: 384 }), 258);
  assert.equal(imageTokens("gemini", { w: 768, h: 768 }), 258);
  assert.equal(imageTokens("gemini", { w: 1024, h: 768 }), 258 * 2);
  assert.equal(imageTokens("gemini", { w: 1024, h: 1536 }), 258 * 2 * 2);
});

test("token estimate: OpenAI 32 px patches with detail high", () => {
  assert.equal(tokenProvider("openai/gpt-5.5"), "openai");
  // 768 px side → 24×24 patches, one token each.
  assert.equal(imageTokens("openai", { w: 768, h: 768 }), 576);
  assert.equal(imageTokens("openai", { w: 1024, h: 576 }), 32 * 18);
  // Capped at 2,500 patches.
  assert.equal(imageTokens("openai", { w: 2048, h: 2048 }), 2500);
  // An unknown provider costs nothing (and no line is shown for it).
  assert.equal(tokenProvider("lmstudio/qwen3-14b"), "other");
  assert.equal(imageTokens("other", { w: 1024, h: 768 }), 0);
  assert.equal(imageCostText("other", 1049).en, "");
});

test("defaults: live view on for desktop, off for the phone", () => {
  assert.equal(liveViewDefault("desktop"), true);
  assert.equal(liveViewDefault("phone"), false);
});

test("defaults: model sees the view on for a local model, off for a cloud one", () => {
  assert.equal(modelSeesDefault("local"), true);
  assert.equal(modelSeesDefault("server"), true);
  assert.equal(modelSeesDefault("cloud"), false);
});

test("per-step budget: one after-frame by default, a pair only when the switch is on", () => {
  // Default: only the frame taken after the step goes to the model, even when a before-frame exists.
  assert.equal(stepBudget(false, false), 1);
  assert.equal(stepBudget(false, true), 1);
  // Switch on: before + after, but the first step of a chat has no before yet.
  assert.equal(stepBudget(true, false), 1);
  assert.equal(stepBudget(true, true), 2);
});

test("per-step log: images and their token estimate are recorded for the pane", () => {
  // Before the first send there is nothing to show.
  assert.deepEqual(stepImages(), { images: 0, tokens: 0 });
  // One frame after the step: one frame's worth of tokens.
  const one = logStepImages(1, { w: 1024, h: 576 }, "anthropic");
  assert.equal(one.images, 1);
  assert.equal(one.tokens, imageTokens("anthropic", { w: 1024, h: 576 }));
  // A "before + after" step carries twice that.
  const two = logStepImages(2, { w: 1024, h: 576 }, "anthropic");
  assert.equal(two.images, 2);
  assert.equal(two.tokens, imageTokens("anthropic", { w: 1024, h: 576 }) * 2);
  // The pane reads the last step back.
  assert.deepEqual(stepImages(), two);
  // A provider without a known cost logs the images without tokens.
  assert.deepEqual(logStepImages(1, { w: 1024, h: 576 }, "other"), { images: 1, tokens: imageTokens("other", { w: 1024, h: 576 }) });
});
