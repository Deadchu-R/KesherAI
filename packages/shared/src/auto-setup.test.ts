import test from "node:test";
import assert from "node:assert/strict";
import { welcomeConsent, autoSetupView, consentChoices, normalizeConsentGb } from "./auto-setup.js";

const base = { engineInstalled: true, hasChatModel: false, freeGb: 100, starter: { name: "Qwen", sizeGb: 5.2 }, autoModelGb: 10 };

test("consent: whole GB, only 0..200", () => {
  assert.equal(normalizeConsentGb(5.2), 6);
  assert.equal(normalizeConsentGb(0), 0);
  for (const bad of [-1, 201, NaN, Infinity, "8", null, undefined]) assert.equal(normalizeConsentGb(bad), null);
});

test("choices: ask first, the starter's size rounded up, round steps, sorted and unique", () => {
  assert.deepEqual(consentChoices(), [0, 8, 16, 32, 64]);
  assert.deepEqual(consentChoices(5.2), [0, 6, 8, 16, 32, 64]);
  assert.deepEqual(consentChoices(16), [0, 8, 16, 32, 64]);
  assert.equal(consentChoices(900).at(-1), 200);
});

test("the model habit says what blocks it first", () => {
  assert.equal(autoSetupView({ ...base, autoModelGb: undefined }).model, "ask-first");
  assert.equal(autoSetupView({ ...base, hasChatModel: true }).model, "have-model");
  assert.equal(autoSetupView({ ...base, starter: undefined }).model, "no-starter");
  assert.equal(autoSetupView({ ...base, autoModelGb: 4 }).model, "too-big");
  assert.equal(autoSetupView({ ...base, freeGb: 9 }).model, "no-room");
  assert.equal(autoSetupView({ ...base, freeGb: undefined }).model, "no-room");
  assert.equal(autoSetupView({ ...base, engineInstalled: false }).model, "waiting-engine");
  assert.equal(autoSetupView({ ...base, gameRunning: true }).model, "game");
  assert.equal(autoSetupView(base).model, "ready");
});

test("the install habit is on unless switched off", () => {
  assert.equal(autoSetupView(base).installOn, true);
  assert.equal(autoSetupView({ ...base, autoInstall: true }).installOn, true);
  assert.equal(autoSetupView({ ...base, autoInstall: false }).installOn, false);
});

test("welcome consent: asked only with a starter and no chat model; ticked when the size covers it", () => {
  const starter = { name: "Qwen3.6 9B", sizeGb: 5.2 };
  assert.deepEqual(welcomeConsent({ model: "ask-first", consentGb: 0, starter }), { checked: false, gb: 6, ...starter });
  assert.equal(welcomeConsent({ model: "ready", consentGb: 8, starter })!.checked, true);
  assert.equal(welcomeConsent({ model: "too-big", consentGb: 4, starter })!.checked, false);
  assert.equal(welcomeConsent({ model: "have-model", consentGb: 0, starter }), null);
  assert.equal(welcomeConsent({ model: "no-starter", consentGb: 0 }), null);
});
