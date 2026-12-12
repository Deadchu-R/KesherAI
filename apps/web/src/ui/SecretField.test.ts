/** The address and key field: left to right, the secret masked, named buttons and a polite live region for "Copied". */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The component file uses the build's automatic JSX; the test runner compiles it the classic way.
(globalThis as { React?: unknown }).React = React;
const { SecretField, SECRET_MASK, secretFieldText } = await import("./SecretField.js");

test("secretFieldText masks a hidden secret and shows a plain value", () => {
  assert.equal(secretFieldText("127.0.0.1:7420", false, ""), "127.0.0.1:7420");
  assert.equal(secretFieldText("k-123", true, ""), SECRET_MASK);
  assert.equal(secretFieldText(undefined, true, ""), SECRET_MASK);
  assert.equal(secretFieldText(undefined, true, "k-123"), "k-123");
});

test("the address is shown left to right with a named Copy and a polite live region", () => {
  const html = renderToStaticMarkup(createElement(SecretField, { label: "Address", value: "127.0.0.1:7420" }));
  assert.match(html, /<code dir="ltr"[^>]*>127\.0\.0\.1:7420<\/code>/);
  assert.match(html, /aria-label="(Copy|העתק) Address"/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /aria-pressed/, "a plain value has no Show");
});

test("the connection key is masked, never in the markup, with Show and Copy", () => {
  const html = renderToStaticMarkup(createElement(SecretField, { label: "Connection key", value: "secret-key-abc", secret: true }));
  assert.ok(!html.includes("secret-key-abc"), "the key is not in the page until Show");
  assert.ok(html.includes(SECRET_MASK));
  assert.match(html, /<code dir="ltr"/);
  assert.match(html, /aria-pressed="false"/);
  assert.match(html, /aria-label="(Copy|העתק) Connection key"/);
  assert.match(html, /aria-live="polite"/);
});
