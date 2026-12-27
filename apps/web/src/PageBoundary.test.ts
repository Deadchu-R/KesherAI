import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ErrorCard, PageBoundary } from "./PageBoundary.js";
import { errorDetails, safeDecode } from "./stale-shell.js";

// The component files use the JSX of the build (automatic); the test runner compiles them the classic way.
(globalThis as { React?: unknown }).React = React;

const render = (el: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(el);

test("the error card names the problem, offers Reload and Copy details, and carries the wrapping class", () => {
  const html = render(createElement(ErrorCard, { error: new Error("boom ".repeat(80)), where: "#/runs" }));
  assert.match(html, /Something went wrong in this page|משהו השתבש בדף הזה/);
  assert.match(html, /Reload|טען מחדש/);
  assert.match(html, /Copy details|העתק פרטים/);
  assert.match(html, /class="page error-card"/);
  assert.match(html, /role="alert"/);
});

test("a code file that failed to load is explained as an update, with a reload", () => {
  const html = render(createElement(ErrorCard, { error: new Error("Failed to fetch dynamically imported module: /assets/RunsPage-x.js"), where: "#/runs" }));
  assert.match(html, /updated|התעדכנה/);
});

test("a panel's card is compact and has no Home link; Try again only when asked", () => {
  const html = render(createElement(ErrorCard, { error: new Error("x"), where: "panel", compact: true }));
  assert.match(html, /error-card compact/);
  assert.doesNotMatch(html, /href="#\/"/);
  assert.doesNotMatch(html, /Try again|נסה שוב/);
});

test("a page crash shows a retry card: Try again first, the raw message folded into closed Details", () => {
  const html = render(createElement(ErrorCard, { error: new Error("Cannot read properties of undefined (reading 'trim')"), where: "#/tasks", onRetry: () => undefined }));
  const retry = html.search(/Try again|נסה שוב/);
  assert.ok(retry > 0 && retry < html.search(/Reload|טען מחדש/), "Try again comes before Reload");
  assert.match(html, /<button type="button" class="btn ui-btn primary">(Try again|נסה שוב)<\/button>/);
  assert.match(html, /<details class="error-card-details"><summary[^>]*>(Details|פרטים)<\/summary>[^]*reading &#x27;trim&#x27;[^]*<\/details>/);
  assert.doesNotMatch(html, /<details[^>]* open/, "the details start closed");
  assert.ok(html.indexOf("reading &#x27;trim&#x27;") > html.indexOf("<details"), "the message is only inside Details");
});

test("a boundary with nothing wrong shows its children", () => {
  assert.match(render(createElement(PageBoundary, { page: "#/x", children: createElement("p", null, "fine") })), /<p>fine<\/p>/);
});

test("the boundary turns a thrown error into the card (derived state)", () => {
  const state = PageBoundary.getDerivedStateFromError(new Error("bad"));
  assert.equal(state.error.message, "bad");
});

test("details to copy hold the place, the message and the stack's first lines", () => {
  const e = new Error("bad thing");
  const text = errorDetails(e, "#/runs", "0.6.573");
  assert.match(text, /KesherAI 0\.6\.573 · #\/runs/);
  assert.match(text, /Error: bad thing/);
});

test("safeDecode never throws on a stray percent sign", () => {
  assert.equal(safeDecode("a%20b"), "a b");
  assert.equal(safeDecode("100%"), "100%");
});
