import assert from "node:assert/strict";
import { test } from "node:test";
import { LightCeiling, cleanQuery, cleanTags, cleanTitle, lightJob } from "./light-model.js";

const signal = new AbortController().signal;

test("cleanTitle strips quotes, labels and the full stop and cuts at 60", () => {
  assert.equal(cleanTitle('Title: "Planning a trip to Rome."\nmore'), "Planning a trip to Rome");
  assert.equal(cleanTitle("**תכנון טיול לרומא**"), "תכנון טיול לרומא");
  assert.equal(cleanTitle("x".repeat(100))?.length, 58);
  assert.equal(cleanTitle("  \n "), undefined);
});

test("cleanTags keeps up to 5 distinct short lowercase tags", () => {
  assert.deepEqual(cleanTags("#Travel, rome, Travel, a, food, wine, history, art"), ["travel", "rome", "food", "wine", "history"]);
  assert.deepEqual(cleanTags("x".repeat(40)), []);
});

test("cleanQuery keeps one line of at most 160 characters", () => {
  assert.equal(cleanQuery('Query: "rome museums opening hours"'), "rome museums opening hours");
  assert.equal(cleanQuery("q".repeat(300))?.length, 160);
});

test("the ceiling allows N calls an hour and frees them after it", () => {
  let t = 0;
  const c = new LightCeiling(2, () => t);
  assert.deepEqual([c.take(), c.take(), c.take()], [true, true, false]);
  t = 3_600_000;
  assert.equal(c.take(), true);
});

test("lightJob without a model, over the ceiling, or with a failing model answers undefined", async () => {
  const none = async () => undefined;
  assert.equal(await lightJob({ ask: none, ceiling: new LightCeiling(5), kind: "title", text: "hello", signal }), undefined);
  const ok = async () => "A title";
  const c = new LightCeiling(1);
  assert.equal(await lightJob({ ask: ok, ceiling: c, kind: "title", text: "hello", signal }), "A title");
  assert.equal(await lightJob({ ask: ok, ceiling: c, kind: "title", text: "hello", signal }), undefined);
  const boom = async (): Promise<string> => { throw new Error("down"); };
  assert.equal(await lightJob({ ask: boom, ceiling: new LightCeiling(5), kind: "query", text: "hello", signal }), undefined);
});

test("lightJob cuts the input and returns tags as an array", async () => {
  let seen = "";
  const ask = async (r: { user: string }) => ((seen = r.user), "aa, bb");
  assert.deepEqual(await lightJob({ ask, ceiling: new LightCeiling(5), kind: "tags", text: "z".repeat(5000), signal }), ["aa", "bb"]);
  assert.equal(seen.length, 1500);
});
