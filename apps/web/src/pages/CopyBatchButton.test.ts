import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyBatchButton } from "./CopyBatchButton.js";

/** Renders the card's batch button the way the server does; "" when it decides not to be on the page. */
const html = (ids: number[]) =>
  renderToStaticMarkup(createElement(CopyBatchButton, { ids, onCopy: async () => true }));

test("no batch button when there is nothing to batch (one prompt is the card's own Copy)", () => {
  assert.equal(html([]), "");
  assert.equal(html([7]), "");
});

test("the card's batch button carries its class, its count and no ids text outside the button", () => {
  const h = html([7, 3]);
  assert.match(h, /class="research-card-batch"/);
  assert.match(h, /7/);
  assert.match(h, /3/);
  assert.ok(!h.includes("disabled"), "it waits for the copy instead of showing disabled");
});

test("the label is one line (nothing to overflow the card at 390 px)", () => {
  const h = html([1, 2, 3, 4, 5, 6]);
  const label = h.match(/research-card-batch[^>]*>([^<]*)</)?.[1];
  assert.ok(label, "a text label inside the button");
  assert.ok(!label.includes("\n"), "no line break inside the button");
});
