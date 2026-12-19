import { test } from "node:test";
import assert from "node:assert/strict";
import { relayOrderForSize } from "./task-inbox.js";

const order = ["ghostcli/claude-fable-5.2", "ghostcli/claude-opus-5", "ghostcli/claude-sonnet-5", "ghostcli/glm-5"];

test("a small task tries the Sonnet-size model first, the rest keep their order", () => {
  assert.deepEqual(relayOrderForSize(order, "S"), ["ghostcli/claude-sonnet-5", "ghostcli/claude-fable-5.2", "ghostcli/claude-opus-5", "ghostcli/glm-5"]);
});

test("M and L tasks, and the setting off, keep Fable / Opus first", () => {
  assert.deepEqual(relayOrderForSize(order, "M"), order);
  assert.deepEqual(relayOrderForSize(order, "L"), order);
  assert.deepEqual(relayOrderForSize(order, "S", false), order);
  assert.deepEqual(relayOrderForSize(["ghostcli/claude-opus-5"], "S"), ["ghostcli/claude-opus-5"]);
});
