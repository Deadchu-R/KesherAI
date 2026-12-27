/** The shared base components: classes, busy state, required aria label, Switch reuse, Card padding, Dialog roles. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";

(globalThis as { React?: unknown }).React = React;
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { Button } = await import("./Button.js");
const { IconButton } = await import("./IconButton.js");
const { Switch, switchStateText } = await import("./Switch.js");
const Rows = await import("./Rows.js");
const { Card } = await import("./Look.js");
const { Select } = await import("./Select.js");
const { Dialog, trapTarget } = await import("./Dialog.js");
const draw = (el: React.ReactElement) => renderToStaticMarkup(el);

test("Button maps variants to the old classes", () => {
  assert.match(draw(createElement(Button, { variant: "primary" }, "Go")), /class="btn ui-btn primary"/);
  assert.match(draw(createElement(Button, { variant: "danger", size: "small" }, "Del")), /danger-btn ui-btn-small/);
  assert.match(draw(createElement(Button, { variant: "link", "data-x": "1" } as never, "More")), /data-x="1"/);
});

test("a busy Button keeps its word, is disabled and says so", () => {
  const html = draw(createElement(Button, { busy: true, busyLabel: "Saving" }, "Save"));
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /disabled/);
  assert.match(html, /Saving/);
});

test("IconButton carries its aria label and the icon-btn class", () => {
  const html = draw(createElement(IconButton, { "aria-label": "Close" }, "x"));
  assert.match(html, /aria-label="Close"/);
  assert.match(html, /class="icon-btn ui-icon-btn"/);
});

test("Switch is SwitchRow, not a copy", () => {
  assert.equal(Switch, Rows.SwitchRow);
  assert.equal(switchStateText, Rows.switchStateText);
});

test("Card keeps hm-card and can add equal padding", () => {
  assert.match(draw(createElement(Card, { padded: true, tone: "good" })), /class="hm-card good ui-card"/);
});

test("Dialog draws a modal dialog only when open", () => {
  assert.equal(draw(createElement(Dialog, { open: false, onClose: () => undefined, title: "T" }, "b")), "");
  const html = draw(createElement(Dialog, { open: true, onClose: () => undefined, title: "Title" }, "body"));
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /aria-label="Title"/);
});

test("a Dialog with a title that is not plain text is still named", () => {
  const html = draw(createElement(Dialog, { open: true, onClose: () => undefined, title: createElement("b", null, "T") }));
  const id = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
  assert.ok(id && html.includes(`<h2 id="${id}"`));
});

test("Tab stays inside the Dialog", () => {
  const list = ["a", "b", "c"];
  assert.equal(trapTarget(list, "c", false, false), "a");
  assert.equal(trapTarget(list, "a", false, true), "c");
  assert.equal(trapTarget(list, "b", false, false), undefined);
  assert.equal(trapTarget(list, "body", true, false), "a");
  assert.equal(trapTarget(list, "box", true, true), "c");
  assert.equal(trapTarget([], "a", false, false), null);
});

test("Card can keep an old card's class and element", () => {
  assert.equal(draw(createElement(Card, { as: "section", variant: "card", className: "stack" }, "x")), '<section class="card stack">x</section>');
  assert.equal(draw(createElement(Card, { as: "li", variant: "bare", className: "item-card" }, "x")), '<li class="item-card">x</li>');
  assert.equal(draw(createElement(Card, null, "x")), '<div class="hm-card">x</div>');
});

test("a bare Dialog keeps only the screen's own classes and draws no heading", () => {
  const html = draw(createElement(Dialog, {
    open: true, onClose: () => undefined, title: "Name", bare: true, as: "form",
    className: "dialog card", backdropClassName: "dialog-backdrop", boxProps: { dir: "auto" },
  }, "body"));
  assert.match(html, /^<div class="dialog-backdrop" role="presentation"><form dir="auto" class="dialog card" role="dialog"/);
  assert.match(html, /aria-label="Name"/);
  assert.doesNotMatch(html, /ui-dialog|<h2/);
});

test("Switch takes a class and a label of its own, and can leave out the state word", () => {
  const html = draw(createElement(Switch, { checked: true, onChange: () => undefined, label: null, className: "biz", showState: false, "aria-label": "Sync" }));
  assert.match(html, /class="switch-row biz"/);
  assert.match(html, /aria-label="Sync"/);
  assert.doesNotMatch(html, /switch-row-state/);
});

test("Select passes data attributes to its button", () => {
  assert.match(draw(createElement(Select, { value: "a", "data-testid": "pick" }, createElement("option", { value: "a" }, "A"))), /<button data-testid="pick"/);
});
