import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sevenQuestionGate, type Finding } from "@kesher/shared";

// The card uses the shared Button, which imports its CSS: stub it before loading the card.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);
const { FindingGateCard } = await import("./FindingGateCard.js");

(globalThis as { React?: unknown }).React = React;

const render = (el: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(el);
const scope = { hosts: ["localhost"] };
const finding: Finding = {
  id: "f1",
  title: "Open task list",
  url: "http://localhost/api/tasks",
  checks: [{ label: "GET", observed: "HTTP 200", expect: "200" }],
  facts: { attackerReachable: true, realDataExposed: true, alreadyMitigated: false },
};

test("finding gate card: done state lists the verdict and all seven questions", () => {
  const html = render(createElement(FindingGateCard, { state: "done", summaries: [sevenQuestionGate(finding, scope)] }));
  assert.match(html, /Open task list/);
  assert.match(html, /CONFIRMED|אושר/);
  assert.equal((html.match(/data-answer=/g) ?? []).length, 7);
});

test("finding gate card: loading, empty and error states", () => {
  assert.match(render(createElement(FindingGateCard, { state: "loading" })), /aria-busy="true"/);
  assert.match(render(createElement(FindingGateCard, { state: "done", summaries: [] })), /No findings|אין ממצאים/);
  const err = render(createElement(FindingGateCard, { state: "error", onRetry: () => undefined }));
  assert.match(err, /role="alert"/);
  assert.match(err, /<button/);
});
