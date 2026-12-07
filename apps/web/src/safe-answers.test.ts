/**
 * The web pages' answer readers (2026-12-07 crash audit): the Logs page and card (logs-view.ts), the Research tab
 * (research-safe.ts) and the Settings sections' lists (safe-answer.ts), fed whole, tiny, `null` and unknown values.
 * Each result is then used the way the page does (its helpers, and the Runs widget drawn), and nothing may throw.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";
import { safeRunViews } from "@kesher/shared";
import { defaultLogSource, fileRefs, linkedSource, safeLogEntries, safeLogMerged, safeLogPatterns, safeLogSearch, safeLogSources, surgingFirst, trendPath } from "./logs-view";
import { safeReaderSettings, safeResearchChats, safeResearchPrompts } from "./research-safe";
import { listOf, withLists } from "./safe-answer";

(globalThis as { React?: unknown }).React = React;
const g = globalThis as Record<string, unknown>;
g.location ??= { hash: "#/runs", href: "http://localhost/#/runs", search: "", pathname: "/" };
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

/** Every value a field may come as from an older PC, the relay or a cut answer. */
const ODD = [null, undefined, "", "brand-new", 0, -1, [], {}, [null]];

/** The object itself, the object with each field replaced by each odd value, and odd wholes. */
function variants(full: Record<string, unknown>): unknown[] {
  return [full, ...Object.keys(full).flatMap((k) => ODD.map((v) => ({ ...full, [k]: v }))), ...ODD];
}

test("log answers: sources, patterns, search, merged and lines read safely and feed the page's helpers", () => {
  const entry = { n: 3, t: 1_700_000_000_000, level: "error", cat: "net", msg: "failed at src/a.ts:12", extra: ["at x", null] };
  const pattern = { id: "p1", template: "failed at <path>", level: "warning", cat: "net", count: 4, first: 1, last: 2, trend: [1, 2, null], rising: true, sample: "failed", label: "ignore", isNew: true, surging: true, surgeRatio: 3 };
  const sources = safeLogSources(variants({ id: "kesher", name: "KesherAI", nameHe: "קשר", group: "kesher", size: 10, modified: 1, removable: true }));
  assert.ok(sources.length > 0 && sources.every((s) => typeof s.id === "string" && s.id && typeof s.name === "string"));
  assert.equal(typeof defaultLogSource(sources), "string");
  assert.equal(linkedSource("#/logs?source=kesher", sources), "kesher");
  for (const x of variants({ patterns: variants(pattern), total: 4, readTruncated: true })) {
    const r = safeLogPatterns(x);
    for (const p of surgingFirst(r.patterns)) {
      assert.equal(typeof trendPath(p.trend), "string");
      assert.equal(typeof (p.template.toLowerCase() + p.sample.toLowerCase()), "string");
    }
  }
  for (const x of variants({ hits: variants({ entry, before: variants(entry), after: [entry] }), matched: 1, truncated: false, total: 9, readTruncated: false, cats: ["net", null] })) {
    const r = safeLogSearch(x);
    for (const h of r.hits) for (const e of [h.entry, ...h.before, ...h.after]) assert.ok(Array.isArray(fileRefs(e.msg)) && (e.extra ?? []).every((l) => typeof l === "string"));
    assert.ok(r.cats.every((c) => typeof c === "string"));
  }
  for (const x of variants({ lines: variants({ source: "kesher", entry }), matched: 1, truncated: false, readTruncated: false })) for (const l of safeLogMerged(x).lines) assert.equal(typeof l.entry.msg, "string");
  assert.deepEqual(safeLogEntries(variants(entry)).filter((e) => e.level === "error").length > 0, true);
});

test("research answers: prompts, chats and settings read safely", () => {
  const prompt = { id: 7, kind: "research", title: "KesherAI#7 Topic", topic: "Topic", ref: "inbox:x", at: 1, prompt: "p", status: "done", file: "f.md", tasks: [{ id: "t1", title: "T", status: "done" }, null, { title: "no id" }], needsRoee: ["a", null], deep: true, deepSubmit: "x" };
  for (const x of variants({ prompts: variants(prompt), next: 8 })) {
    const r = safeResearchPrompts(x);
    for (const p of r.prompts) {
      assert.ok(["not-sent", "sent", "scheduled", "done"].includes(p.status) && typeof p.title === "string" && typeof p.prompt === "string");
      assert.ok((p.tasks ?? []).every((t) => typeof t.id === "string" && typeof t.title === "string"));
      assert.ok((p.needsRoee ?? []).every((n) => typeof n === "string"));
    }
  }
  const chats = safeResearchChats(variants({ id: "c1", title: "Chat", reqId: 7, at: 1, scheduled: true, file: "f", mark: "keep", status: "sent", hint: "duplicate" }));
  assert.ok(chats.length > 0 && chats.every((c) => typeof c.title === "string" && c.id));
  assert.equal(safeResearchChats([{ id: "c", hint: "brand-new", mark: "brand-new" }])[0]!.hint, undefined);
  assert.deepEqual(safeReaderSettings({ notifyOn: true, megaChatIds: ["a", null], megaTail: null }), { notifyOn: true, megaChatIds: ["a"], megaTail: 0 });
  assert.equal(safeReaderSettings(null), undefined);
});

test("settings answers: lists are real arrays without null rows; optional lists stay optional", () => {
  assert.deepEqual(listOf([1, null, undefined, "a"]), [1, "a"]);
  assert.deepEqual(listOf(null), []);
  assert.deepEqual(listOf({ length: 2 }), []);
  type Log = { visitors: unknown[]; refused: unknown[]; requests?: unknown[]; x: number };
  assert.deepEqual(withLists<Log>({ x: 1, visitors: null, refused: [null, { a: 1 }] }, ["visitors", "refused"], ["requests"]), { x: 1, visitors: [], refused: [{ a: 1 }] });
  assert.deepEqual(withLists<Log>({ x: 1, visitors: [], refused: [], requests: null }, ["visitors", "refused"], ["requests"]), { x: 1, visitors: [], refused: [] });
  assert.deepEqual(withLists<Log>({ x: 1, requests: [null, 2] }, ["visitors"], ["requests"]), { x: 1, visitors: [], requests: [2] });
  assert.equal(withLists<Log>(null, ["visitors"]), undefined);
  assert.equal(withLists<Log>([1], ["visitors"]), undefined);
});

test("runs: the Runs widget draws every checked run (no model, new state, null fields)", async () => {
  const { RunWidget } = await import("./pages/RunsPage.js");
  const full = { id: "r1", conversationId: "c", title: "T", executor: "opencode", model: "a/b", state: "working", startedAt: 1, updatedAt: "" };
  for (const r of safeRunViews(variants(full))) assert.match(renderToStaticMarkup(createElement(RunWidget, { run: r })), /runs-widget/);
});
