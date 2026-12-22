import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";

// The component files use the JSX of the build (automatic); the test runner compiles them the classic way.
(globalThis as { React?: unknown }).React = React;
const g = globalThis as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
g.window ??= globalThis;
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { OneListDrafts, SYNC_BATCH } = await import("./OneListSync.js");

const drafts = Array.from({ length: 7 }, (_, i) => ({ itemId: `0a/x/${i}`, category: "0a" as const, title: `Item number ${i}`, goal: "g" }));
const draw = (list: typeof drafts, armed = false) => renderToStaticMarkup(createElement(OneListDrafts, { drafts: list, busy: false, armed, onAdd: () => undefined }));

test("only the first batch of missing items shows, with the number to add", () => {
  const html = draw(drafts);
  assert.ok(html.includes("Item number 4"));
  assert.ok(!html.includes(`Item number ${SYNC_BATCH}`));
  assert.ok(html.includes(String(SYNC_BATCH)));
});

test("the first tap warns before anything is added, and nothing missing has no button", () => {
  assert.ok(draw(drafts, true).includes('role="status"'));
  assert.ok(!draw([]).includes("<button"));
});
