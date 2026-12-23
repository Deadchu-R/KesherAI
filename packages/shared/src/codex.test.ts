import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_DEFAULTS, codexPickParts, codexPickText, codexRunChoice, codexSettingsOf } from "./codex.js";

test("codexSettingsOf: off by default, 3 at once, 500 a day; a bad cap or model is cleaned, never trusted", () => {
  assert.deepEqual(codexSettingsOf(undefined), CODEX_DEFAULTS);
  assert.deepEqual(CODEX_DEFAULTS, { enabled: false, dailyCap: 500, parallel: 3, model: "gpt-6.2-sol", effort: "medium", askModel: "", askEffort: "low", takeHeavy: false, pull: true, askCap: 300 });
  assert.deepEqual(codexSettingsOf({ enabled: true, dailyCap: 5.6, model: " gpt-5-codex ", takeHeavy: true, effort: "ultra", askEffort: "medium" }), { enabled: true, dailyCap: 6, model: "gpt-5-codex", effort: "medium", askModel: "", askEffort: "medium", takeHeavy: true, pull: true, askCap: 300, parallel: 3 });
  assert.equal(codexSettingsOf({ pull: false }).pull, false, "taking from the queue can be turned off");
  assert.equal(codexSettingsOf({ dailyCap: 9999 }).dailyCap, 1000);
  assert.equal(codexSettingsOf({ dailyCap: -3 }).dailyCap, 0);
  assert.equal(codexSettingsOf({ dailyCap: "x" }).dailyCap, 500);
  assert.equal(codexSettingsOf({ model: "gpt; rm -rf /" }).model, "gpt-6.2-sol", "only a plain model name (else the default)");
  assert.equal(codexSettingsOf({ enabled: "yes" }).enabled, false);
});

test("codexRunChoice: a task's own model and reasoning over the settings (Sol at medium); other providers' names are ignored", () => {
  const set = { model: "gpt-6.2-sol", effort: "medium" as const };
  assert.deepEqual(codexRunChoice(undefined, set), { model: "gpt-6.2-sol", effort: "medium" });
  assert.deepEqual(codexRunChoice("gpt-6.3-astra@high", set), { model: "gpt-6.3-astra", effort: "high" });
  assert.deepEqual(codexRunChoice("@low", set), { model: "gpt-6.2-sol", effort: "low" });
  assert.deepEqual(codexRunChoice("gpt-6-luna", set), { model: "gpt-6-luna", effort: "medium" });
  assert.deepEqual(codexRunChoice("opencode-go/glm-5.3", set), { model: "gpt-6.2-sol", effort: "medium" });
  assert.deepEqual(codexRunChoice("gpt-6.3-astra@ultra", set), { model: "gpt-6.2-sol", effort: "medium" }, "a level KesherAI does not offer is not passed");
});

test("the task page's model and reasoning chips read and write the task's model field", () => {
  assert.deepEqual(codexPickParts(undefined), { model: "", effort: "" });
  assert.deepEqual(codexPickParts("gpt-6.3-astra@high"), { model: "gpt-6.3-astra", effort: "high" });
  assert.deepEqual(codexPickParts("@low"), { model: "", effort: "low" });
  assert.deepEqual(codexPickParts("Gemini 3 Pro"), { model: "", effort: "" });
  assert.equal(codexPickText("gpt-6-luna", ""), "gpt-6-luna");
  assert.equal(codexPickText("", "high"), "@high");
  assert.equal(codexPickText("", ""), "");
  for (const v of ["gpt-6-luna", "gpt-6-luna@low", "@medium", ""]) assert.equal(codexPickText(codexPickParts(v).model, codexPickParts(v).effort), v);
});
