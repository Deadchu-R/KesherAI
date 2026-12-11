/* global Buffer */
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareOutputs } from "./check-hub-js.mjs";

test("the same files with the same bytes: no drift", () => {
  const files = new Map([["apps/hub/page/app.js", "a"], ["packages/shared/src/x.js", "b"]]);
  assert.deepEqual(compareOutputs(files, new Map(files)), { changed: [], missing: [], extra: [] });
});

test("changed, missing and extra files are named, sorted", () => {
  const built = new Map([["b.js", "new"], ["a.js", "same"], ["d.js", "x"], ["c.js", "x"]]);
  const committed = new Map([["b.js", "old"], ["a.js", "same"], ["z.js", "gone"], ["y.js", "gone"]]);
  assert.deepEqual(compareOutputs(built, committed), { changed: ["b.js"], missing: ["c.js", "d.js"], extra: ["y.js", "z.js"] });
});

test("bytes count: a line-ending difference is drift; files that are not compiler output are left alone", () => {
  const built = new Map([["a.js", Buffer.from("x\n")]]);
  const committed = new Map([["a.js", Buffer.from("x\r\n")], ["README.md", "notes"], ["data.json", "{}"]]);
  assert.deepEqual(compareOutputs(built, committed), { changed: ["a.js"], missing: [], extra: [] });
});
