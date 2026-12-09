import test from "node:test";
import assert from "node:assert/strict";
import { autoSetupView, consentChoices, normalizeConsentGb } from "./auto-setup.js";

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
