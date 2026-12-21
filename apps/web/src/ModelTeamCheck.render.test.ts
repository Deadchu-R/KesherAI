/** Draws ModelTeamCheck and RemoteWakeNote in every state, in Hebrew and English, with and without the optional parts. */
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

const { ModelTeamCheck } = await import("./ModelTeamCheck.js");
const { RemoteWakeNote } = await import("./RemoteWakeNote.js");
const { setLocale } = await import("./i18n.js");

const ROWS = [
  { id: "a", name: "Qwen3-8B", role: "critic" as const, checked: true, status: "ready" as const, note: "another family" },
  { id: "b", name: "Gemma 3", role: "planner" as const, checked: false, status: "notLoaded" as const },
  { id: "c", name: "Llama", role: "translator" as const, checked: false, status: "checking" as const },
  { id: "d", name: "Main", role: "answer" as const, checked: true },
];

test("ModelTeamCheck draws checked and unchecked rows with role, status and state, in both languages", () => {
  for (const loc of ["en", "he"] as const) {
    setLocale(loc);
    const html = renderToStaticMarkup(createElement(ModelTeamCheck, { rows: ROWS, onToggle: () => undefined, label: "team" }));
    assert.equal((html.match(/role="checkbox"/g) ?? []).length, 4);
    assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 2);
    assert.equal((html.match(/aria-checked="false"/g) ?? []).length, 2);
    assert.match(html, loc === "en" ? /Critic/ : /מבקר/);
    assert.match(html, loc === "en" ? /Not loaded/ : /לא טעון/);
    assert.match(html, /<bdi dir="auto">Qwen3-8B<\/bdi>/);
  }
  setLocale("en");
  assert.match(renderToStaticMarkup(createElement(ModelTeamCheck, { rows: ROWS, onToggle: () => undefined, label: "x", single: true })), /role="radiogroup"[^>]*>.*role="radio"/);
  assert.doesNotThrow(() => renderToStaticMarkup(createElement(ModelTeamCheck, { rows: [], onToggle: () => undefined, label: "x" })));
});

test("RemoteWakeNote draws loading, empty, error and done, and the cloud button only when given", () => {
  setLocale("en");
  const draw = (state: "loading" | "empty" | "error" | "done", onCloud?: () => void) => renderToStaticMarkup(createElement(RemoteWakeNote, { state, onWake: () => undefined, ...(onCloud ? { onCloud } : {}) }));
  assert.match(draw("loading"), /Waking…/);
  assert.match(draw("loading"), /disabled/);
  assert.match(draw("empty"), /Wake the screen/);
  assert.match(draw("error"), /Try again.*Could not wake the screen/);
  assert.match(draw("done"), /Screen is on/);
  assert.doesNotMatch(draw("error"), /cloud model/);
  assert.match(draw("loading", () => undefined), /Continue on a cloud model meanwhile/);
  assert.match(draw("error", () => undefined), /cloud model/);
  assert.doesNotMatch(draw("done", () => undefined), /cloud model/);
  assert.match(renderToStaticMarkup(createElement(RemoteWakeNote, { state: "loading", onWake: () => undefined, onCloud: () => undefined, cloudName: "Gemini" })), /Continue on a cloud model meanwhile.*\(Gemini\)/);
  setLocale("he");
  assert.match(draw("error", () => undefined), /נסה שוב.*לא הצלחתי להעיר.*בענן/);
  setLocale("en");
});
