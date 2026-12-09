/** Shared empty / loading / error views and status / switch rows: text, roles, RTL attributes, one action. Deterministic (static markup). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
const { EmptyState, ErrorRetry, LoadingRows, loadingWord } = await import("./StateViews.js");
const { CardHead, StatusRow, SwitchRow, switchStateText } = await import("./Rows.js");
const draw = (el: React.ReactElement) => renderToStaticMarkup(el);

test("loadingWord adds the seconds only after 10 s", () => {
  assert.equal(loadingWord("memory", 9, false), "Loading memory");
  assert.equal(loadingWord("memory", 12, false), "Loading memory · 12 s");
  assert.equal(loadingWord("זיכרון", 12, true), "טוען: זיכרון · 12 שנ׳");
});

test("EmptyState: icon, one sentence, optional single action", () => {
  const html = draw(createElement(EmptyState, { icon: "box", text: "Nothing here yet", action: { label: "Add", onClick: () => undefined } }));
  assert.match(html, /<svg/);
  assert.match(html, /dir="auto">Nothing here yet</);
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.equal(draw(createElement(EmptyState, { text: "x" })).includes("<button"), false);
});

test("LoadingRows draws the requested skeleton rows and a status role", () => {
  const html = draw(createElement(LoadingRows, { what: "tasks", rows: 4 }));
  assert.equal(html.match(/state-skel-row/g)?.length, 4);
  assert.match(html, /role="status"/);
});

test("ErrorRetry is an alert with what, why and one Retry button", () => {
  const html = draw(createElement(ErrorRetry, { what: "Could not read", why: "busy", onRetry: () => undefined }));
  assert.match(html, /role="alert"/);
  assert.match(html, /Could not read/);
  assert.equal(html.match(/<button/g)?.length, 1);
});

test("switchStateText names the default and never relies on colour", () => {
  assert.equal(switchStateText(false, false, false), "off (default)");
  assert.equal(switchStateText(true, false, false), "on");
  assert.equal(switchStateText(true, undefined, true), "פעיל");
  assert.equal(switchStateText(false, false, true), "כבוי (ברירת מחדל)");
});

test("SwitchRow is a real switch with its text state and hint", () => {
  const html = draw(createElement(SwitchRow, { checked: false, defaultChecked: false, onChange: () => undefined, label: "Pause for games", hint: "Frees the graphics card" }));
  assert.match(html, /role="switch"/);
  assert.match(html, /כבוי \(ברירת מחדל\)/); // the test locale is Hebrew
  assert.match(html, /Frees the graphics card/);
});

test("StatusRow shows the state word, and the action keeps its aria label and busy word", () => {
  const html = draw(createElement(StatusRow, { name: "Model", state: "Running", tone: "good", value: "4.2 GB", action: { label: "Stop", busy: true, busyLabel: "Stopping…", ariaLabel: "Stop the model", onClick: () => undefined } }));
  assert.match(html, /tone-good[^>]*>Running</);
  assert.match(html, /aria-label="Stop the model"/);
  assert.match(html, /disabled=""[^>]*>Stopping…</);
});

test("CardHead puts the title first and the state at the end", () => {
  const html = draw(createElement(CardHead, { icon: "gear", title: "Processor", state: "Busy 40%", tone: "warn" }));
  assert.ok(html.indexOf("Processor") < html.indexOf("Busy 40%"));
  assert.match(html, /<h2/);
});
