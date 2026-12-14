import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_DEFAULTS, codexSettingsOf } from "./codex.js";

test("codexSettingsOf: off by default, 20 a day; a bad cap or model is cleaned, never trusted", () => {
  assert.deepEqual(codexSettingsOf(undefined), CODEX_DEFAULTS);
  assert.deepEqual(CODEX_DEFAULTS, { enabled: false, dailyCap: 20, model: "", takeHeavy: false });
  assert.deepEqual(codexSettingsOf({ enabled: true, dailyCap: 5.6, model: " gpt-5-codex ", takeHeavy: true }), { enabled: true, dailyCap: 6, model: "gpt-5-codex", takeHeavy: true });
  assert.equal(codexSettingsOf({ dailyCap: 9999 }).dailyCap, 200);
  assert.equal(codexSettingsOf({ dailyCap: -3 }).dailyCap, 0);
  assert.equal(codexSettingsOf({ dailyCap: "x" }).dailyCap, 20);
  assert.equal(codexSettingsOf({ model: "gpt; rm -rf /" }).model, "", "only a plain model name");
  assert.equal(codexSettingsOf({ enabled: "yes" }).enabled, false);
});
