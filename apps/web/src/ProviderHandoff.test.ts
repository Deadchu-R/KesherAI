import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
const g = globalThis as Record<string, unknown>;
const store = new Map<string, string>();
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.window ??= globalThis;

const { ProviderHandoffCard, ActiveLeadBadge, parseProviderHandoff } = await import("./ProviderHandoff.js");

test("the card shows old provider, new provider and resume status", () => {
  const ev = parseProviderHandoff({ type: "provider_handoff", from: "claude", to: "local-qwen", resume: "resumed" });
  assert.ok(ev);
  const html = renderToStaticMarkup(createElement(ProviderHandoffCard, { event: ev }));
  assert.match(html, /claude/);
  assert.match(html, /local-qwen/);
  assert.match(html, /provider-handoff-resume resumed/);
});

test("long provider names wrap: every text block lives in a class that wraps", () => {
  const long = "x".repeat(300);
  const ev = parseProviderHandoff({ type: "provider_handoff", from: long, to: long, resume: "failed", reason: long });
  assert.ok(ev);
  const html = renderToStaticMarkup(createElement(ProviderHandoffCard, { event: ev }));
  assert.match(html, /provider-handoff-route/);
  assert.match(html, /provider-handoff-reason/);
  assert.doesNotMatch(html, /white-space:\s*nowrap/);
});

test("a bad event is not a handoff; an unknown resume reads as pending", () => {
  assert.equal(parseProviderHandoff(null), undefined);
  assert.equal(parseProviderHandoff({ type: "other" }), undefined);
  assert.equal(parseProviderHandoff({ type: "provider_handoff", from: "a" }), undefined);
  assert.equal(parseProviderHandoff({ type: "provider_handoff", from: "a", to: "b", resume: "??" })?.resume, "pending");
});

test("the active-lead badge names the provider", () => {
  assert.match(renderToStaticMarkup(createElement(ActiveLeadBadge, { provider: "gemini" })), /gemini/);
});
