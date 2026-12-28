/** The phone's bottom bar: the computer keeps its own four; in remote it is the phone app's Home, Chat, On phone, More. */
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
const { PhoneTabs, RemoteMoreItems } = await import("./PhoneTabs.js");
setLocale("en");

const bar = (hash = "#/") => renderToStaticMarkup(createElement(PhoneTabs, { hash, onChats: () => undefined }));
const labels = (html: string) => [...html.matchAll(/<small>([^<]*)<\/small>/g)].map((m) => m[1]);

test("the computer's narrow window keeps its bar", () => {
  store.clear();
  assert.deepEqual(labels(bar()), ["Chats", "New", "Tools", "Settings"]);
});

test("in the phone app the bar has the phone's four items", () => {
  store.clear();
  store.set("kesher-app-home", "http://app.local/");
  const html = bar();
  assert.deepEqual(labels(html), ["Home", "Chat", "On phone", "More"]);
  assert.match(html, /href="http:\/\/app\.local\/local\.html\?tab=chat"/);
  assert.equal(bar("#/c/1"), "");
});

test("a paired browser has no model on the phone, so no On phone", () => {
  store.clear();
  store.set("kesher-token", "x");
  assert.deepEqual(labels(bar()), ["Home", "Chat", "More"]);
});

test("More reaches every entry the old bar had", () => {
  store.clear();
  store.set("kesher-app-home", "http://app.local/");
  const html = renderToStaticMarkup(createElement(RemoteMoreItems, { study: true, onEdit: () => undefined, onComputers: () => undefined }));
  for (const href of ["#/new", "#/apps", "#/settings", "#/study"]) assert.ok(html.includes(`href="${href}"`), href);
});
