import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryColor, categoryHue, categoryStyle } from "./category-hue";

test("known categories keep their fixed, different hues", () => {
  const ids = ["games", "art", "code", "study", "writing", "research", "everyday", "system", "more"];
  const hues = ids.map(categoryHue);
  assert.equal(new Set(hues).size, ids.length);
  assert.equal(categoryHue("code"), 205);
});

test("an unknown category gets a stable hue inside the wheel", () => {
  const a = categoryHue("plugin-photos");
  assert.equal(a, categoryHue("plugin-photos"));
  assert.ok(a >= 0 && a < 360);
});

test("the colour is darker on a light theme and lighter on a dark one", () => {
  assert.equal(categoryColor("art", false), "hsl(330 70% 68%)");
  assert.equal(categoryColor("art", true), "hsl(330 55% 42%)");
});

test("the style carries the colour in one custom property", () => {
  assert.deepEqual(categoryStyle("code", true), { "--cat": categoryColor("code", true) });
});

test("the Models page tabs have their own different hues", () => {
  const ids = ["chat", "code", "image", "video", "music", "speech", "more", "storage"];
  assert.equal(new Set(ids.map(categoryHue)).size, ids.length);
});

test("the menu's page groups have fixed hues apart from each other", () => {
  const ids = ["create", "work", "assistant", "system"];
  assert.equal(new Set(ids.map(categoryHue)).size, ids.length);
  assert.equal(categoryHue("create"), 330);
});

test("the computer states have hues apart from each other", () => {
  assert.equal(new Set(["online", "asleep", "offline"].map(categoryHue)).size, 3);
});

test("the design canvas's categories have hues apart from each other", () => {
  const ids = ["chat", "tools", "editors", "engines", "models", "devices", "autonomy", "settings", "design"];
  assert.equal(new Set(ids.map(categoryHue)).size, ids.length);
});
