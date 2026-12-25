/** The redesign's shared cards and rows: classes match the shared CSS (render test). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";

(globalThis as { React?: unknown }).React = React;
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { Card, LinkRow, SectionHeading } = await import("./Look.js");

test("Look draws the classes the shared CSS styles", () => {
  const css = readFileSync(new URL("../../../android/www/look.css", import.meta.url), "utf8");
  const html = renderToStaticMarkup(
    createElement("div", null,
      createElement(SectionHeading, null, "Waiting"),
      createElement(Card, { tone: "warn" }, "x"),
      createElement(LinkRow, { name: "Study", note: "3" })),
  );
  assert.match(html, /class="hm-card warn"/);
  assert.match(html, /type="button" class="hm-link"/);
  for (const c of html.matchAll(/class="([^"]+)"/g)) for (const name of c[1]!.split(" ")) assert.ok(css.includes(`.${name}`), name);
});

test("the phone app loads the same file", () => {
  assert.match(readFileSync(new URL("../../../android/www/phone-shell.css", import.meta.url), "utf8"), /@import "look\.css";/);
});
