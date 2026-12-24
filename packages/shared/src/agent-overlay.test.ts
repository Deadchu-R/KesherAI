import { test } from "node:test";
import assert from "node:assert/strict";
import { agentOverlayHtml, cursorNear, agentOverlayView, elapsedText, overlayKey, overlayMode, runsOnPc, type AgentOverlayFrame } from "./index.js";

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

test("elapsedText floors fractional seconds and switches formats at one hour", () => {
  assert.equal(elapsedText(0), "0:00");
  assert.equal(elapsedText(999), "0:00");
  assert.equal(elapsedText(3_599_999), "59:59");
  assert.equal(elapsedText(3_600_000), "1:00:00");
});

test("overlayKey tracks overflow as well as changes to displayed rows", () => {
  const f: AgentOverlayFrame = { enabled: true, paused: false, runs: [run("a", 0), run("b", 1), run("c", 2)] };
  const full = overlayKey(agentOverlayView(f, 1000));
  assert.notEqual(overlayKey(agentOverlayView({ ...f, runs: [...f.runs, run("d", 3)] }, 1000)), full);
});

test("overlayKey distinguishes colons in titles and executor names", { todo: "Unescaped field separators can make different rows share a key" }, () => {
  const first = agentOverlayView({
    enabled: true, paused: false, runs: [run("a", 0, { title: "Plan:draft", executor: "Local" })],
  }, 1000);
  const second = agentOverlayView({
    enabled: true, paused: false, runs: [run("a", 0, { title: "Plan", executor: "draft:Local" })],
  }, 1000);
  assert.notEqual(overlayKey(first), overlayKey(second));
});

test("agentOverlayHtml: every text is escaped and the buttons are the overlay's own links", () => {
  const v = agentOverlayView({ enabled: true, paused: false, runs: [run("a<b", 0, { title: '<img src=x onerror="1">', executor: "A&B" })] }, 1000);
  const html = agentOverlayHtml(v);
  assert.ok(!html.includes("<img") && html.includes("&lt;img") && html.includes("A&amp;B"));
  assert.ok(html.includes("kesher-ao://stop/task/a%3Cb") && html.includes("kesher-ao://pause"));
  assert.ok(html.includes("default-src 'none'"));
});

test("overlayMode: a saved dot stays, a waiting approval opens the card, quiet time shrinks, a window leaves the row", () => {
  const base = { saved: "full" as const, windowOpen: false, waiting: 0, idleMs: 0, autoSec: 0 };
  assert.equal(overlayMode(base), "full");
  assert.equal(overlayMode({ ...base, saved: "dot" }), "dot");
  assert.equal(overlayMode({ ...base, saved: "dot", waiting: 1 }), "full");
  assert.equal(overlayMode({ ...base, saved: "dot", waiting: 1, windowOpen: true }), "row");
  assert.equal(overlayMode({ ...base, autoSec: 10, idleMs: 9_999 }), "full");
  assert.equal(overlayMode({ ...base, autoSec: 10, idleMs: 10_000 }), "dot");
  assert.equal(overlayMode({ ...base, autoSec: 10, idleMs: 99_000, waiting: 1 }), "full");
  assert.equal(overlayMode({ ...base, autoSec: 0, idleMs: 99_000 }), "full");
  assert.equal(overlayMode({ ...base, autoSec: -1, idleMs: 99_000 }), "full");
  assert.equal(overlayMode({ ...base, windowOpen: true }), "row");
  assert.equal(overlayMode({ ...base, saved: "row" }), "row");
});

test("agentOverlayView: waiting runs, the auto-shrink delay (clamped) and the PC's saved dot", () => {
  const f: AgentOverlayFrame = { enabled: true, paused: false, runs: [run("a", 0), run("b", 1, { waiting: true })], autoMinSec: 30, pcMin: true };
  const v = agentOverlayView(f, 1000);
  assert.deepEqual([v.waiting, v.waitingKey, v.autoMinSec, v.pcMin], [1, "task:b", 30, true]);
  assert.equal(agentOverlayView({ ...f, autoMinSec: -5 }, 0).autoMinSec, 0);
  assert.equal(agentOverlayView({ ...f, autoMinSec: 99999 }, 0).autoMinSec, 3600);
  assert.equal(agentOverlayView(undefined, 0).waiting, 0);
});

test("overlayKey and agentOverlayHtml: the size is part of the key; the dot page has one link and the count; the card a Minimize link", () => {
  const v = agentOverlayView({ enabled: true, paused: false, runs: [run("a", 0), run("b", 1)] }, 1000);
  assert.notEqual(overlayKey(v, "full"), overlayKey(v, "dot"));
  const dot = agentOverlayHtml(v, "dot");
  assert.ok(dot.includes("kesher-ao://max") && dot.includes("<bdi>2</bdi>") && !dot.includes("//stop"));
  const card = agentOverlayHtml(v);
  assert.ok(card.includes("kesher-ao://min") && card.includes("kesher-ao://pause"));
});

test("agentOverlayHtml renders a zero count when empty and includes overflow in the dot count", () => {
  const empty = agentOverlayView(undefined, 0);
  assert.ok(agentOverlayHtml(empty, "dot").includes("<bdi>0</bdi>"));
  assert.ok(!agentOverlayHtml(empty).includes("kesher-ao://stop/"));

  const overflow = agentOverlayView({
    enabled: true, paused: false, runs: [run("a", 0), run("b", 1), run("c", 2), run("d", 3)],
  }, 1000);
  assert.ok(agentOverlayHtml(overflow, "dot").includes("<bdi>4</bdi>"));
  assert.ok(agentOverlayHtml(overflow).includes('<div class="m">+1</div>'));
});

test("runsOnPc counts only executors that physically work on the PC", () => {
  for (const ex of ["local", "antigravity", "claude"]) assert.equal(runsOnPc(ex), true, ex);
  for (const ex of ["gemini", "gemini-chat", "gemini-code", "opencode", "ghostcli", "opus", "auto", "Local", "local ", "", undefined]) assert.equal(runsOnPc(ex), false, String(ex));
});

test("overlayMode peek: the mouse near a dot opens the card (row under a window); without it the dot stays", () => {
  const base = { saved: "dot", windowOpen: false, waiting: 0, idleMs: 0, autoSec: 0 } as const;
  assert.equal(overlayMode({ ...base, peek: true }), "full");
  assert.equal(overlayMode({ ...base, peek: true, windowOpen: true }), "row");
  assert.equal(overlayMode({ ...base, peek: false }), "dot");
  assert.equal(overlayMode({ ...base, saved: "full", autoSec: 5, idleMs: 9000, peek: true }), "full");
});

test("cursorNear: inside the window grown by the margin, not beyond it", () => {
  const r = { x: 100, y: 100, width: 56, height: 32 };
  assert.equal(cursorNear({ x: 110, y: 110 }, r, 0), true);
  assert.equal(cursorNear({ x: 90, y: 110 }, r, 0), false);
  assert.equal(cursorNear({ x: 90, y: 110 }, r, 20), true);
  assert.equal(cursorNear({ x: 160, y: 140 }, r, 28), true);
  assert.equal(cursorNear({ x: 200, y: 140 }, r, 28), false);
  assert.equal(cursorNear({ x: 184, y: 160 }, r, 28), true);
  assert.equal(cursorNear({ x: 185, y: 160 }, r, 28), false);
  assert.equal(cursorNear({ x: 0, y: 0 }, { x: 0, y: 0, width: 0, height: 0 }, 0), true);
  assert.equal(cursorNear({ x: -1, y: 0 }, { x: 0, y: 0, width: 0, height: 0 }, 0), false);
  assert.equal(cursorNear({ x: -30, y: -25 }, { x: -40, y: -30, width: 20, height: 10 }, 0), true);
});

test("agentOverlayView: a computer run's phase reaches its row; idle is left out", () => {
  const run = { kind: "computer" as const, id: "c1", title: "t", executor: "Gemini", startedAt: 0 };
  const f = (phase?: "idle" | "typing") => ({ enabled: true, paused: false, runs: [{ ...run, ...(phase ? { phase } : {}) }] });
  assert.equal(agentOverlayView(f("typing"), 1000).rows[0]?.phase, "typing");
  assert.equal(agentOverlayView(f("idle"), 1000).rows[0]?.phase, undefined);
  assert.equal(agentOverlayView(f(), 1000).rows[0]?.phase, undefined);
});
