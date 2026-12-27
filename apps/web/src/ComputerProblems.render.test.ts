/** Settings › Computer control: why it is unavailable, in both languages (render test, no network). */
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
// ui/Button imports ui/base.css, which node cannot load: an empty module, as in ui/base.test.ts.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { ComputerProblems } = await import("./ComputerProblems.js");
const { setLocale } = await import("./i18n.js");

const draw = (support: Parameters<typeof ComputerProblems>[0]["support"]) => renderToStaticMarkup(createElement(ComputerProblems, { support, onCheck: () => undefined }));

test("says why control is unavailable in Hebrew and English, and nothing when it works", () => {
  assert.equal(draw(null), "");
  assert.equal(draw({ platform: "linux", ok: true, problems: [] }), "");
  const bad = { platform: "linux" as const, ok: false, problems: ["wayland" as const, "no-xdotool" as const] };
  setLocale("en");
  assert.match(draw(bad), /not available here.*Wayland.*xdotool.*Check again/);
  setLocale("he");
  assert.match(draw(bad), /לא זמינה כאן.*Wayland.*xdotool.*בדוק שוב/);
});
