import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerNames } from "./task-owner.js";

test("known owners get their names", () => {
  assert.deepEqual(ownerNames("roee"), ["אתה", "You"]);
  assert.deepEqual(ownerNames("kesher"), ["KesherAI", "KesherAI"]);
});

test("self-work page: a run or task with no owner, or an unknown one, never throws", () => {
  assert.deepEqual(ownerNames(undefined), ["", ""]);
  assert.deepEqual(ownerNames(null), ["", ""]);
  assert.deepEqual(ownerNames("gemini"), ["gemini", "gemini"]);
  // The page spreads the pair into L(he, en): it must always be iterable.
  for (const o of [undefined, null, "", "x"]) assert.equal([...ownerNames(o)].length, 2);
});
