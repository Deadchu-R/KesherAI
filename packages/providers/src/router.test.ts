import { test } from "node:test";
import assert from "node:assert/strict";
import { autoRoute, DEFAULT_TASK_PROFILES, profileFor, routeTask } from "./router.js";

test("Hebrew prompts (Unicode range \u0590-\u05FF) route to the hebrew profile", () => {
  assert.equal(routeTask({ text: "תכתוב לי מכתב בעברית" }), "hebrew");
  assert.equal(autoRoute({ text: "שלום, מה שלומך?" }).modelId, DEFAULT_TASK_PROFILES.hebrew.modelId);
});

test("a Hebrew code question is code, not hebrew", () => {
  assert.equal(routeTask({ text: "יש באג בקוד שלי" }), "code");
});

test("an attached picture routes to vision", () => {
  assert.equal(routeTask({ text: "מה יש בתמונה", image: true }), "vision");
  assert.equal(routeTask({ text: "check out photo.jpg here" }), "vision");
});

test("coding sessions route to code by extension or words", () => {
  assert.equal(routeTask({ text: "fix the bug in src/app.ts" }), "code");
  assert.equal(routeTask({ text: "write a python function" }), "code");
});

test("deep offline jobs route to deep_offline, also when no cloud is allowed", () => {
  assert.equal(routeTask({ text: "run a deep research on local models" }), "deep_offline");
  assert.equal(routeTask({ text: "hello", noCloud: true }), "deep_offline");
});

test("everything else is the chat profile", () => {
  assert.equal(autoRoute({ text: "hello there" }).why, "chat");
});

test("profileFor: the user's mapping wins, a missing task falls back to the default", () => {
  assert.equal(profileFor("hebrew", { hebrew: { modelId: "llamacpp/Other", why: "hebrew" } }).modelId, "llamacpp/Other");
  assert.equal(profileFor("code", { hebrew: { modelId: "llamacpp/Other", why: "hebrew" } }).modelId, DEFAULT_TASK_PROFILES.code.modelId);
});
