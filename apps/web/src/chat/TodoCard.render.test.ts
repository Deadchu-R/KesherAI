import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../i18n";
import { TodoCard } from "./TodoCard";
import { todoView } from "./todo-view";

(globalThis as { React?: unknown }).React = React;
(globalThis as Record<string, unknown>).document ??= { documentElement: {} };

test("TodoCard renders a closed disclosure for a completed step in both locales", () => {
  const view = todoView([{ type: "todo", items: [
    { id: "1", title: "בדיקת השינויים", state: "done", details: "כל הבדיקות עברו." },
    { id: "2", title: "Summarize the work", state: "pending" },
  ] }])!;

  for (const [locale, label] of [["en", "Tasks"], ["he", "משימות"]] as const) {
    setLocale(locale);
    const html = renderToStaticMarkup(React.createElement(TodoCard, { view, busy: true }));
    assert.match(html, new RegExp(`${label} · <bdi dir="ltr">1/2</bdi>`));
    assert.match(html, /<details class="todo-step-details"><summary>.*בדיקת השינויים.*<\/summary><div class="todo-step-note" dir="auto">כל הבדיקות עברו\.<\/div><\/details>/);
    assert.equal(html.match(/class="todo-step-details"/g)?.length, 1);
    assert.match(html, /<span class="todo-step-title" dir="auto">Summarize the work<\/span>/);
  }
});
