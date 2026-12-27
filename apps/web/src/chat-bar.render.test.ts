/** Draws the chat's ⚙ panel and Settings' "Buttons in a chat" card: a shared switch per button, both languages. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";

(globalThis as { React?: unknown }).React = React;
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.sessionStorage ??= g.localStorage;
g.window ??= globalThis;
g.document ??= { documentElement: { lang: "", dir: "" } };
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { BAR_BUTTONS, ChatBarForm, ChatBarSection } = await import("./ChatBar.js");
const { setLocale } = await import("./i18n.js");

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

test("the chat's ⚙ panel draws one switch per button, on or off in words", () => {
  for (const loc of ["en", "he"] as const) {
    setLocale(loc);
    const html = renderToStaticMarkup(createElement(ChatBarForm, { kind: "chat", bar: { team: true }, onChange: () => undefined }));
    assert.equal(count(html, /role="switch"/g), BAR_BUTTONS.length);
    assert.match(html, loc === "en" ? /Model team<\/span><span[^>]*>on</ : /צוות מודלים<\/span><span[^>]*>פעיל</);
    assert.match(html, loc === "en" ? /Coach<\/span><span[^>]*>off \(default\)/ : /מאמן<\/span><span[^>]*>כבוי \(ברירת מחדל\)/);
    assert.match(html, loc === "en" ? /Like the default/ : /כמו ברירת המחדל/);
  }
  setLocale("en");
  assert.doesNotMatch(renderToStaticMarkup(createElement(ChatBarForm, { kind: "chat", bar: undefined, onChange: () => undefined })), /Like the default/);
});

test("Settings' card draws the same switches", () => {
  setLocale("en");
  const html = renderToStaticMarkup(createElement(ChatBarSection));
  assert.equal(count(html, /role="switch"/g), BAR_BUTTONS.length);
  assert.match(html, /Steps<\/span><span[^>]*>on \(default\)/);
});
