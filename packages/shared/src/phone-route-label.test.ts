import { test } from "node:test";
import assert from "node:assert/strict";
import { answeredByLabel, phoneRouteLabel } from "./phone-route-label.js";

const REASONS = [
  "a game runs, no local model",
  "CPU model is loaded",
  "GPU model was already loaded",
  "CPU model, allowed to load now",
  "no local model ready (by day nothing is loaded for a phone question)",
  "no local model set up",
  "provider",
  "no local model set up; quota out: claude, gemini; no provider with quota left",
];

test("phoneRouteLabel: every reason reads in Hebrew without raw English keys", () => {
  for (const r of REASONS) {
    const he = phoneRouteLabel(r, "he");
    assert.match(he, /[\u0590-\u05FF]/, r);
    assert.doesNotMatch(he.replace(/claude|gemini/g, ""), /[A-Za-z]/, `raw English left in: ${he}`);
  }
});

test("phoneRouteLabel: English, quota names, and an unknown reason stays as it is", () => {
  assert.equal(phoneRouteLabel("GPU model was already loaded", "en"), "the GPU model was already loaded");
  assert.equal(phoneRouteLabel("provider; quota out: claude", "en"), "a cloud provider; quota is out at claude");
  assert.equal(phoneRouteLabel("provider; quota out: claude", "he"), "ספק ענן; המכסה נגמרה אצל claude");
  assert.equal(phoneRouteLabel("something new", "he"), "something new");
});

test("answeredByLabel: the model id stays, the reason is translated; a plain model is untouched", () => {
  assert.equal(answeredByLabel("cpu/m.gguf (GPU model was already loaded)", "he"), "cpu/m.gguf (מודל כרטיס המסך כבר היה טעון)");
  assert.equal(answeredByLabel("freecloud/auto", "he"), "freecloud/auto");
});
