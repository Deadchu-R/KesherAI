import { test } from "node:test";
import assert from "node:assert/strict";
import { agentOverlayHtml, agentOverlayView, elapsedText, overlayKey, type AgentOverlayFrame } from "./index.js";

const run = (id: string, startedAt: number, extra = {}) => ({ kind: "task" as const, id, title: `משימה ${id}`, executor: "Antigravity", startedAt, ...extra });

test("agentOverlayView: hidden when nothing runs, when off, or from an older PC", () => {
  assert.equal(agentOverlayView(undefined, 0).visible, false);
  assert.equal(agentOverlayView({ enabled: true, paused: false, runs: [] }, 0).visible, false);
  const off = agentOverlayView({ enabled: false, paused: false, runs: [run("a", 0)] }, 5000);
  assert.deepEqual([off.visible, off.rows.length, off.canPause], [false, 0, false]);
});

test("agentOverlayView: oldest first, at most three rows and a +N, elapsed time, display of the first", () => {
  const f: AgentOverlayFrame = { enabled: true, paused: false, runs: [run("d", 4000), run("a", 1000, { display: "2" }), run("c", 3000), run("b", 2000), run("e", 5000)] };
  const v = agentOverlayView(f, 65_000);
  assert.deepEqual(v.rows.map((r) => r.id), ["a", "b", "c"]);
  assert.equal(v.more, 2);
  assert.equal(v.rows[0]!.elapsed, "1:04");
  assert.equal(v.display, "2");
  assert.equal(v.headHe, "5 סוכנים פועלים על המחשב");
  assert.equal(agentOverlayView({ ...f, runs: [run("a", 0)] }, 1000).headEn, "An agent is working on this PC");
});

test("agentOverlayView: long titles are cut on one line; an empty title gets a Hebrew default by kind", () => {
  const v = agentOverlayView({ enabled: true, paused: false, runs: [run("a", 0, { title: `${"x".repeat(80)}\nnext` }), { kind: "computer", id: "c", title: " ", executor: "Gemini", startedAt: 1 }] }, 10);
  assert.ok(v.rows[0]!.title.length <= 38 && v.rows[0]!.title.endsWith("…") && !v.rows[0]!.title.includes("\n"));
  assert.equal(v.rows[1]!.title, "שליטה במחשב");
});

test("elapsedText and overlayKey: hours; the key ignores the clock but sees a new run", () => {
  assert.equal(elapsedText(3_725_000), "1:02:05");
  assert.equal(elapsedText(-5), "0:00");
  const f: AgentOverlayFrame = { enabled: true, paused: false, runs: [run("a", 0)] };
  assert.equal(overlayKey(agentOverlayView(f, 1000)), overlayKey(agentOverlayView(f, 90_000)));
  assert.notEqual(overlayKey(agentOverlayView(f, 1000)), overlayKey(agentOverlayView({ ...f, runs: [...f.runs, run("b", 1)] }, 1000)));
  assert.equal(overlayKey(agentOverlayView(undefined, 0)), "");
});

test("agentOverlayHtml: every text is escaped and the buttons are the overlay's own links", () => {
  const v = agentOverlayView({ enabled: true, paused: false, runs: [run("a<b", 0, { title: '<img src=x onerror="1">', executor: "A&B" })] }, 1000);
  const html = agentOverlayHtml(v);
  assert.ok(!html.includes("<img") && html.includes("&lt;img") && html.includes("A&amp;B"));
  assert.ok(html.includes("kesher-ao://stop/task/a%3Cb") && html.includes("kesher-ao://pause"));
  assert.ok(html.includes("default-src 'none'"));
});
