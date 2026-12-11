import assert from "node:assert/strict";
import { test } from "node:test";
import { LightCeiling, LightJobs, cleanQuery, cleanTags, cleanTitle, lightJob, lightSwitchOn, worthRewriting } from "./light-model.js";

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


test("each light job has its own switch, all off by default", () => {
  assert.equal(lightSwitchOn(undefined, "title"), false);
  assert.equal(lightSwitchOn({ on: true }, "tags"), false);
  assert.equal(lightSwitchOn({ tags: true }, "tags"), true);
  assert.equal(lightSwitchOn({ tags: true }, "query"), false);
  assert.equal(lightSwitchOn({ query: true }, "query"), true);
});

test("only a sentence is worth rewriting, not a few keywords", () => {
  assert.equal(worthRewriting("rome museums"), false);
  assert.equal(worthRewriting("what did the lecture say about the french revolution causes"), true);
  assert.equal(worthRewriting("מה אמרו בהרצאה על הסיבות למהפכה הצרפתית"), true);
});

test("LightJobs: off, no model and a running game load nothing; the ceiling counts all jobs", async () => {
  let calls = 0;
  const ask = async () => ((calls++), "Rome, Food, Wine");
  let settings: { on?: boolean; tags?: boolean; query?: boolean; perHour?: number } = {};
  let game = false;
  let model = true;
  const jobs = new LightJobs({ ask: () => (model ? ask : undefined), settings: () => settings, gameRunning: () => game, now: () => 0 });
  assert.equal(await jobs.run("tags", "a trip to rome", signal), undefined);
  assert.equal(jobs.lastSkip, "off");
  settings = { tags: true, query: true, perHour: 2 };
  model = false;
  assert.equal(await jobs.run("tags", "a trip to rome", signal), undefined);
  assert.equal(jobs.lastSkip, "no-model");
  model = true;
  game = true;
  assert.equal(await jobs.run("tags", "a trip to rome", signal), undefined);
  assert.equal(jobs.lastSkip, "game");
  assert.equal(calls, 0);
  game = false;
  assert.deepEqual(await jobs.run("tags", "a trip to rome", signal), ["rome", "food", "wine"]);
  assert.equal(jobs.lastSkip, undefined);
  assert.equal(await jobs.run("query", "where to eat in rome near the colosseum tonight", signal), "Rome, Food, Wine");
  assert.equal(await jobs.run("tags", "again", signal), undefined);
  assert.equal(jobs.lastSkip, "ceiling");
  assert.equal(calls, 2);
  assert.equal(jobs.usedThisHour(), 2);
});

test("LightJobs: a game check that fails counts as a game (nothing loads)", async () => {
  let calls = 0;
  const jobs = new LightJobs({ ask: () => async () => ((calls++), "x y"), settings: () => ({ on: true }), gameRunning: () => Promise.reject(new Error("unreadable")) });
  assert.equal(await jobs.run("title", "hello there", signal), undefined);
  assert.equal(jobs.lastSkip, "game");
  assert.equal(calls, 0);
});

test("LightJobs: a raised hourly limit keeps the calls already made", async () => {
  let settings = { on: true, perHour: 1 };
  const jobs = new LightJobs({ ask: () => async () => "A title", settings: () => settings, gameRunning: () => false, now: () => 0 });
  assert.equal(await jobs.run("title", "first", signal), "A title");
  assert.equal(await jobs.run("title", "second", signal), undefined);
  settings = { on: true, perHour: 2 };
  assert.equal(await jobs.run("title", "third", signal), "A title");
  assert.equal(await jobs.run("title", "fourth", signal), undefined);
});
