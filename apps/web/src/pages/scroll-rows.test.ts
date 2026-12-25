import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { refreshLibrary } from "../library";
import { ROW_STEP } from "../list-window";
import { filterBankRows } from "./bank-rows";
import type { BankItem } from "./BankPage";

// The node test runner uses classic JSX and Vite normally handles the page's CSS import.
(globalThis as { React?: typeof React }).React = React;
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { ArchivedPage } = await import("./ArchivedPage.js");
const { BankRows } = await import("./BankPage.js");
const { createElement } = React;

test("the archive initially draws one batch out of 2,000 archived chats", async (t) => {
  const archived = Array.from({ length: 2_000 }, (_, i) => ({
    id: `chat-${i}`,
    title: `Chat number ${i}`,
    kind: "chat",
    archived: true,
    updatedAt: new Date(Date.UTC(2025, 0, 1) - i * 1000).toISOString(),
  }));
  t.mock.method(globalThis, "fetch", (path: string) => {
    assert.ok(path === "/api/projects" || path === "/api/conversations");
    return Promise.resolve(Response.json(path === "/api/projects" ? [] : archived));
  });
  await refreshLibrary();

  const html = renderToStaticMarkup(createElement(ArchivedPage));
  assert.equal(html.match(/class="card archived-row"/g)?.length, ROW_STEP);
  assert.match(html, /href="#\/c\/chat-0"/);
  assert.doesNotMatch(html, /href="#\/c\/chat-1999"/);
  assert.match(html, /1940/);
});

const bankItems: BankItem[] = Array.from({ length: 2_000 }, (_, i) => ({
  id: `media-${i}`,
  name: `Media number ${i}`,
  kind: "image",
  size: i + 1,
  createdAt: i < 30 ? "2025-01-02" : "2025-01-01",
  ...(i === 1999 ? { prompt: "Distant search match" } : {}),
}));

function drawBank(items: BankItem[], groupOf: (item: BankItem) => string) {
  return renderToStaticMarkup(createElement(BankRows<BankItem, string>, {
    items,
    groupOf,
    renderGroup: (group, rows) => createElement("section", { key: group, "data-group": group },
      rows.map((item) => createElement("button", { key: item.id, className: "bank-card" }, item.name))),
  }));
}

test("one media batch spans day groups and search can find the last of 2,000 cards", () => {
  const groupByDay = (item: BankItem) => item.createdAt;
  const first = drawBank(filterBankRows(bankItems, "", "", 0, "new"), groupByDay);
  assert.equal(first.match(/class="bank-card"/g)?.length, ROW_STEP);
  assert.equal(first.match(/data-group=/g)?.length, 2);
  assert.doesNotMatch(first, /Media number 1999/);
  assert.match(first, /1940/);

  const searched = drawBank(filterBankRows(bankItems, "  DISTANT search MATCH ", "image", 0, "new"), groupByDay);
  assert.equal(searched.match(/class="bank-card"/g)?.length, 1);
  assert.match(searched, /Media number 1999/);
  assert.doesNotMatch(searched, /show-more-rows/);
});

test("duplicate groups share one card budget, including a group larger than the budget", () => {
  const first = drawBank(bankItems, (item) => item.id === "media-0" || item.id === "media-1" ? "pair" : "large-group");
  assert.equal(first.match(/class="bank-card"/g)?.length, ROW_STEP);
  assert.equal(first.match(/data-group=/g)?.length, 2);
  assert.doesNotMatch(first, /Media number 1999/);
});
