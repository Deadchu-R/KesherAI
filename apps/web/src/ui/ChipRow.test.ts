/** The chip row's fold: five show, a chosen chip is never folded away, the order stays. Deterministic (pure + static markup). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
const { ChipRow, splitChips } = await import("./ChipRow.js");

const ids = ["a", "b", "c", "d", "e", "f", "g"];

test("splitChips shows the first five and folds the rest", () => {
  assert.deepEqual(splitChips(ids, ["a"]), { shown: ["a", "b", "c", "d", "e"], folded: ["f", "g"] });
});

test("splitChips keeps a chosen chip visible, in place", () => {
  assert.deepEqual(splitChips(ids, ["g"]), { shown: ["a", "b", "c", "d", "g"], folded: ["e", "f"] });
});

test("splitChips with few chips folds nothing", () => {
  assert.deepEqual(splitChips(["a", "b"], []), { shown: ["a", "b"], folded: [] });
});

test("ChipRow names the fold, the check and the counts", () => {
  const html = renderToStaticMarkup(createElement(ChipRow, { label: "Filter", selected: ["b"], onToggle: () => undefined, options: ids.map((id, i) => ({ id, label: id, count: i })) }));
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /\+2/);
  assert.match(html, /role="group" aria-label="Filter"/);
  assert.match(html, /✓/);
});
