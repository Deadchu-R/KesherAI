import { test } from "node:test";
import assert from "node:assert/strict";
import { asConnectorPermission, connectorDecision, starterPrompts } from "./connector-permission.js";

const read = { readOnlyHint: true };
const write = { readOnlyHint: false, destructiveHint: false };
const destroy = { readOnlyHint: false, destructiveHint: true };

test("asConnectorPermission keeps only the four tiers", () => {
  assert.equal(asConnectorPermission("low-risk"), "low-risk");
  assert.equal(asConnectorPermission("always"), undefined);
  assert.equal(asConnectorPermission(3), undefined);
});

test("connectorDecision follows each tier", () => {
  assert.deepEqual(connectorDecision("ask", read).action, "ask");
  assert.equal(connectorDecision("ask", read).noAlways, true);
  assert.equal(connectorDecision("read", read).action, "allow");
  assert.equal(connectorDecision("read", write).action, "deny");
  assert.equal(connectorDecision("low-risk", write).action, "allow");
  assert.equal(connectorDecision("low-risk", destroy).action, "ask");
  assert.equal(connectorDecision("low-risk", undefined).action, "ask", "no hints counts as possibly destructive");
  assert.equal(connectorDecision("auto", destroy).action, "allow");
});

test("connectorDecision never runs a changing tool in plan mode", () => {
  assert.equal(connectorDecision("auto", write, true).action, "deny");
  assert.equal(connectorDecision("auto", read, true).action, "allow");
});

test("starterPrompts puts read-only tools first and falls back to one question", () => {
  const p = starterPrompts("Notion", [{ name: "create_page" }, { name: "searchPages", annotations: read }], false, 1);
  assert.deepEqual(p, ["Use Notion to search pages"]);
  assert.deepEqual(starterPrompts("X", [], true), ["מה אפשר לעשות עם X?"]);
});
