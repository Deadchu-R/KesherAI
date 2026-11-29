import { test } from "node:test";
import assert from "node:assert/strict";
import { PrefixWatch, prefixTokens } from "./prefix-watch.js";

test("PrefixWatch: names the changed block once per chat; nothing on the first turn or when unchanged", () => {
  const w = new PrefixWatch();
  assert.deepEqual(w.check({ "system prompt": "You are KesherAI.", tools: "[a]" }), []);
  assert.deepEqual(w.check({ "system prompt": "You are KesherAI.", tools: "[a]" }), []);
  assert.deepEqual(w.check({ "system prompt": "You are KesherAI. 10:42", tools: "[a]" }), ["system prompt"]);
  assert.deepEqual(w.check({ "system prompt": "changed again", tools: "[a,b]" }), [], "warned once");
});

test("PrefixWatch: several blocks changed are all named", () => {
  const w = new PrefixWatch();
  w.check({ "system prompt": "a", tools: "x" });
  assert.deepEqual(w.check({ "system prompt": "b", tools: "y" }), ["system prompt", "tools"]);
});

test("prefixTokens: characters over this model's ratio", () => {
  assert.equal(prefixTokens({ a: "x".repeat(400), b: "y".repeat(400) }, 4), 200);
  assert.equal(prefixTokens({}, 0), 0);
});
