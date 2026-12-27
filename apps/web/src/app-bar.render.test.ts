/** The top bar in remote: one "where it runs" control, and a title for pages. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";

(globalThis as { React?: unknown }).React = React;
const store = new Map<string, string>();
const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const style = Object.assign([] as string[], { setProperty: () => undefined, removeProperty: () => undefined });
const def = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
def("location", { hash: "#/", href: "http://localhost/", search: "", pathname: "/", host: "localhost", hostname: "localhost", origin: "http://localhost", protocol: "http:" });
def("localStorage", storage);
def("sessionStorage", storage);
def("window", globalThis);
def("navigator", { platform: "Linux", userAgent: "node", language: "en" });
def("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
def("addEventListener", () => undefined);
def("removeEventListener", () => undefined);
def("dispatchEvent", () => true);
const classList = { contains: () => false, add: () => undefined, remove: () => undefined, toggle: () => false };
def("document", { documentElement: { dataset: {}, style, classList, setAttribute: () => undefined, removeAttribute: () => undefined }, body: { classList, style: {}, dataset: {} }, title: "KesherAI", activeElement: null, hidden: false, head: { append: () => undefined, appendChild: () => undefined }, createElement: () => ({ style: {}, setAttribute: () => undefined, remove: () => undefined }), getElementById: () => null, querySelector: () => null, addEventListener: () => undefined, removeEventListener: () => undefined });
def("fetch", async () => new Response("{}", { status: 404, headers: { "content-type": "application/json" } }));
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return /[.]css([?]|$)/.test(u) ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { setLocale } = await import("./i18n.js");
const { AppBar } = await import("./AppBar.js");
setLocale("en");

const bar = (hash = "#/") => renderToStaticMarkup(createElement(AppBar, { hash, online: true, sidebarOpen: false, onSidebar: () => undefined, onLocale: () => undefined }));

test("in the phone app there is one where-it-runs control", () => {
  store.clear();
  store.set("kesher-app-home", "http://app.local/");
  const html = bar();
  assert.equal(html.split('aria-label="Where it runs').length - 1, 1);
  assert.doesNotMatch(html, /device-seg/);
  assert.match(html, /class="appbar away"/);
});

test("the computer's own bar has no where control", () => {
  store.clear();
  const html = bar();
  assert.doesNotMatch(html, /Where it runs/);
  assert.match(html, /class="appbar"/);
});

test("pages have a bar title, also by sub-route and query", () => {
  store.clear();
  for (const [hash, title] of [["#/tasks", "Tasks"], ["#/task-inbox?design", "Task inbox"], ["#/study/calc", "Study"]]) assert.equal(/<span class="bar-page">([^<]*)</.exec(bar(hash))?.[1], title, hash);
});
