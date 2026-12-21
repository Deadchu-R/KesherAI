/** Draws the plugin updates card in each of its states, in both languages (render test, no network). */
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

const { PluginUpdatesCard } = await import("./PluginUpdatesCard.js");
const { setLocale } = await import("./i18n.js");

const noop = () => undefined;
const actions = { onUpdateAll: noop, onConfirm: noop, onCancel: noop, onCheck: noop, onSkip: noop, onRetry: noop };
const rec = (name: string, o: object = {}) => ({ name, installed_version: "1.0.0", latest_version: "1.0.0", pinned: false, skipped_version: "", ...o });
const draw = (view: Parameters<typeof PluginUpdatesCard>[0]["view"]) => renderToStaticMarkup(createElement(PluginUpdatesCard, { view, actions }));

for (const loc of ["en", "he"] as const) {
  test(`PluginUpdatesCard draws all four states (${loc})`, () => {
    setLocale(loc);
    assert.match(draw({ phase: "loading", records: [] }), /aria-busy="true"/);
    assert.match(draw({ phase: "error", records: [] }), /role="alert"/);
    assert.match(draw({ phase: "ready", records: [] }), /pu-card/);
    const done = draw({ phase: "ready", records: [rec("a")] });
    assert.match(done, /pu-done/);
    assert.doesNotMatch(done, /pu-btn[^>]*>(Update all|עדכן הכול)/);
    const mixed = draw({ phase: "ready", records: [rec("a", { latest_version: "2.0.0" }), rec("b", { latest_version: "2.0.0", pinned: true }), rec("c", { latest_version: "2.0.0", skipped_version: "2.0.0" })] });
    assert.match(mixed, /pu-update-available/);
    assert.match(mixed, /pu-pinned/);
    assert.match(mixed, /pu-skipped/);
    assert.match(mixed, loc === "he" ? /עדכן הכול \(1\)/ : /Update all \(1\)/);
    assert.match(draw({ phase: "ready", records: [rec("a", { latest_version: "2.0.0" })], confirm: true }), loc === "he" ? /כן, עדכן/ : /Yes, update/);
  });
}
