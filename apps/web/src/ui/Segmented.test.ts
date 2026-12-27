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

test("Segmented keeps radio and pressed rows' own roles, and a spoken name", () => {
  const radio = draw("pc", { kind: "radio" });
  assert.match(radio, /role="radiogroup"/);
  assert.equal(radio.match(/role="radio"/g)?.length, 3);
  assert.equal(radio.match(/aria-checked="true"/g)?.length, 1);
  assert.doesNotMatch(radio, /aria-selected|role="tab/);
  const pressed = draw("pc", { kind: "pressed" });
  assert.match(pressed, /role="group"/);
  assert.equal(pressed.match(/aria-pressed="true"/g)?.length, 1);
  assert.equal(pressed.match(/aria-pressed="false"/g)?.length, 2);
  assert.doesNotMatch(pressed, /role="(tab|radio)"/);
  const named = renderToStaticMarkup(createElement(Segmented, { options: [{ id: "1", label: "1", name: "Monitor 1" }], value: "1", onChange: () => undefined, "aria-label": "Monitors" }));
  assert.match(named, /aria-label="Monitor 1"/);
});
