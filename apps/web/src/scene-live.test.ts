import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAME_LONG_EDGE,
  frameDownscale,
  frameFit,
  imageCostText,
  imageTokens,
  liveViewDefault,
  mapPointToCapture,
  modelSeesDefault,
  PROVIDER_LONG_EDGE,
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

test("frameFit: a frame is downscaled to the provider's ceiling, never beyond it", () => {
  // The ceilings themselves: Anthropic 1568, Gemini and OpenAI 2048, an unknown provider 1024.
  assert.deepEqual(PROVIDER_LONG_EDGE, { anthropic: 1568, gemini: 2048, openai: 2048, other: FRAME_LONG_EDGE });
  // A 4K HiDPI capture on the three cloud providers: Anthropic 1568, Gemini 2048, OpenAI 2048.
  assert.deepEqual(frameFit("anthropic", 3840, 2160), { w: 1568, h: 882 });
  assert.deepEqual(frameFit("gemini", 3840, 2160), { w: 2048, h: 1152 });
  assert.deepEqual(frameFit("openai", 3840, 2160), { w: 2048, h: 1152 });
  // 1280x720 already fits every ceiling here: the frame is sent as it is.
  for (const p of ["anthropic", "gemini", "openai", "other"] as const) assert.deepEqual(frameFit(p, 1280, 720), { w: 1280, h: 720 });
  // An unknown provider keeps the conservative 1024 cap; proportions always kept; empty stays empty.
  assert.equal(Math.max(...Object.values(frameFit("other", 1920, 1080))), FRAME_LONG_EDGE);
  assert.equal(Math.max(...Object.values(frameFit("anthropic", 768, 1024))), 1024);
  assert.deepEqual(frameFit("gemini", 0, 0), { w: 0, h: 0 });
});

test("mapPointToCapture: a point maps back within 2 px even on HiDPI scales", () => {
  // The same 2560x1440 capture (200% DPI) on two providers; the model's point maps back onto a real pixel.
  for (const provider of ["anthropic", "openai", "gemini", "other"] as const) {
    const sent = frameFit(provider, 2560, 1440);
    const point = { x: Math.round(sent.w / 3), y: Math.round(sent.h / 2) };
    const back = mapPointToCapture(sent, { w: 2560, h: 1440 }, point);
    assert.ok(Math.abs(back.x - (2560 / 3)) <= 2, `${provider}: x off by ${back.x - 2560 / 3}`);
    assert.ok(Math.abs(back.y - 720) <= 2, `${provider}: y off by ${back.y - 720}`);
  }
  // A frame already at the ceiling: the point comes back unchanged (the identity scale).
  const sent = frameFit("openai", 1280, 720);
  assert.deepEqual(mapPointToCapture(sent, { w: 1280, h: 720 }, { x: 400, y: 300 }), { x: 400, y: 300 });
  // A broken sent size does not divide by zero.
  assert.deepEqual(mapPointToCapture({ w: 0, h: 0 }, { w: 2560, h: 1440 }, { x: 10, y: 20 }), { x: 10, y: 20 });
});

test("defaults: model sees the view on for a local model, off for a cloud one", () => {
  assert.equal(modelSeesDefault("local"), true);
  assert.equal(modelSeesDefault("server"), true);
  assert.equal(modelSeesDefault("cloud"), false);
});
