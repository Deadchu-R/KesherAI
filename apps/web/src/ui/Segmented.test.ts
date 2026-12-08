/** The shared segmented control: one lit choice, the tab roles the app-wide arrow keys need, names, and no throw on odd input. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The component file uses the build's automatic JSX; the test runner compiles it the classic way.
(globalThis as { React?: unknown }).React = React;
const { Segmented } = await import("./Segmented.js");

const options = [
  { id: "pc", label: "The computer" },
  { id: "phone", label: "This phone", title: "Phone health" },
  { id: "off", label: "Off", disabled: true },
];
const draw = (value: string | undefined, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(Segmented, { options, value, onChange: () => undefined, "aria-label": "Which device", ...extra }));

test("Segmented lights only the chosen option and uses tab roles", () => {
  const html = draw("phone");
  assert.match(html, /role="tablist"/);
  assert.match(html, /aria-label="Which device"/);
  assert.equal(html.match(/aria-selected="true"/g)?.length, 1);
  assert.equal(html.match(/role="tab"/g)?.length, 3);
  assert.match(html, /<button[^>]*class="on"[^>]*>(<span[^>]*>)?This phone/);
});

test("Segmented keeps titles, disabled and long labels inside their box", () => {
  const html = draw("pc");
  assert.match(html, /title="Phone health"/);
  assert.match(html, /disabled=""[^>]*>.*Off/);
  assert.match(html, /class="seg-label" dir="auto"/);
});

test("Segmented with no or an unknown value lights nothing and takes a wrapper class", () => {
  assert.equal(draw(undefined).match(/aria-selected="true"/g), null);
  assert.equal(draw("nope").match(/aria-selected="true"/g), null);
  assert.match(draw("pc", { className: "logs-tabs" }), /class="seg-pills logs-tabs"/);
  assert.equal(renderToStaticMarkup(createElement(Segmented, { options: [], value: undefined, onChange: () => undefined, "aria-label": "x" })).includes("<button"), false);
});
