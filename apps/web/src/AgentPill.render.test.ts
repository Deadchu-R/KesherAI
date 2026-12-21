/** Draws the agent pill in each status, expanded and minimized, in both languages (render test). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";

(globalThis as { React?: unknown }).React = React;
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.location ??= { hash: "#/", href: "http://localhost/", search: "", pathname: "/" };
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.sessionStorage ??= g.localStorage;
g.window ??= globalThis;
g.document ??= { documentElement: {} };
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { AgentPill } = await import("./AgentPill.js");
const { setLocale } = await import("./i18n.js");

for (const loc of ["en", "he"] as const) {
  test(`AgentPill draws every status, expanded and minimized (${loc})`, () => {
    setLocale(loc);
    for (const status of ["working", "waiting", "idle"] as const) {
      for (const expanded of [true, false]) {
        const html = renderToStaticMarkup(createElement(AgentPill, { status, label: "2 agents", count: 2, expanded, onToggle: () => undefined }));
        assert.match(html, new RegExp(`ao-pill-${status}`));
        assert.match(html, new RegExp(`aria-expanded="${expanded}"`));
        assert.match(html, /<bdi class="ao-num">2<\/bdi>/);
        assert.match(html, expanded ? (loc === "he" ? /מזער/ : /Minimize/) : (loc === "he" ? /הרחב/ : /Expand/));
      }
    }
    assert.doesNotMatch(renderToStaticMarkup(createElement(AgentPill, { status: "idle", label: "x", expanded: false, onToggle: () => undefined })), /ao-num/);
  });
}
